"""Save the tmux sessions and bring them back after a reboot.

Saved once a minute: session names, windows, panes, folders and the Claude Code
conversation of each pane. Restored only when the machine has booted since the
last save. Restored Claude sessions wait for the user; nothing is sent to them.
"""
import json, os, pwd, re, shlex, shutil, subprocess, time
from pathlib import Path

from .config import MAC, private_write

CLAUDE_HOME = Path.home() / ".claude"
SHELL = os.environ.get("SHELL") or pwd.getpwuid(os.getuid()).pw_shell or "/bin/sh"
KEEP_FLAGS = ("--permission-mode", "--model")


def run(cmd):
    return subprocess.run(cmd, capture_output=True, text=True, stdin=subprocess.DEVNULL, timeout=20)


def boot_id():
    if MAC:
        return run(["/usr/sbin/sysctl", "-n", "kern.bootsessionuuid"]).stdout.strip()
    try:
        return Path("/proc/sys/kernel/random/boot_id").read_text().strip()
    except OSError:      # some Android versions hide it: use the time of the boot
        return f"time:{time.time() - time.clock_gettime(time.CLOCK_BOOTTIME):.0f}"


def same_boot(old, new):
    if (old or "").startswith("time:") and new.startswith("time:"):
        return abs(float(old[5:]) - float(new[5:])) < 60     # the clock may be corrected a little
    return old == new


def claude_path():
    local = Path.home() / ".local/bin/claude"
    return str(local) if local.exists() else shutil.which("claude") or "claude"


def processes():
    """{pid: (parent pid, start time or None, arguments)}"""
    table = {}
    if MAC:
        for line in run(["/bin/ps", "-axww", "-o", "pid=,ppid=,args="]).stdout.splitlines():
            pid, parent, *args = line.split()
            table[int(pid)] = int(parent), None, args
        return table
    for d in Path("/proc").iterdir():
        if d.name.isdigit():
            try:
                fields = (d / "stat").read_text().rsplit(")", 1)[1].split()
                table[int(d.name)] = int(fields[1]), fields[19], (d / "cmdline").read_text().split("\0")
            except (OSError, IndexError, UnicodeDecodeError):
                continue
    return table


def transcript(conversation):
    if not re.fullmatch(r"[0-9a-f-]{8,36}", conversation or ""):
        return None
    found = list(CLAUDE_HOME.glob(f"projects/*/{conversation}*.jsonl"))
    return found[0] if len(found) == 1 else None


def claude_by_pane(pane_pids):
    """{pane pid: {"id", "dir", "flags"}}; id is None if Claude runs but its conversation is unknown."""
    records, table = [], processes()
    for f in (CLAUDE_HOME / "sessions").glob("*.json"):
        try:
            r = json.loads(f.read_text())
            p = table.get(r["pid"])
            if p and (p[1] is None or p[1] == r.get("procStart", p[1])):
                records.append(r)
        except (OSError, ValueError, KeyError):
            continue
    jobs = {r["jobId"]: r.get("sessionId") for r in records if r.get("jobId")}
    found = {}
    for r in records:
        if r.get("kind") != "interactive":
            continue
        pid = r["pid"]
        while pid > 1 and pid not in pane_pids:
            pid = table[pid][0] if pid in table else 0
        if pid not in pane_pids:
            continue
        # A "parked" conversation goes on in a background job with a newer transcript.
        job = r.get("parkedJobId")
        path = (transcript(jobs.get(job) or job) if job else None) or transcript(r.get("sessionId"))
        args = table[r["pid"]][2]
        flags = [x for a, b in zip(args, args[1:]) if a in KEEP_FLAGS for x in (a, b)]
        found[pid] = {"id": path and path.stem, "dir": path and path.parent.name, "cwd": r.get("cwd"), "flags": flags}
    return found


def snapshot(tmux):
    """Current sessions, or [] when tmux is not running."""
    fields = ["session_name", "window_index", "window_name", "automatic-rename", "window_layout",
              "window_active", "pane_active", "pane_pid", "pane_start_path", "pane_current_path"]
    out = run([*tmux, "list-panes", "-a", "-F", "\t".join("#{%s}" % f for f in fields)])
    rows = [dict(zip(fields, line.split("\t"))) for line in out.stdout.splitlines() if line.count("\t") == len(fields) - 1]
    claude = claude_by_pane({int(r["pane_pid"]) for r in rows})
    sessions = {}
    for r in rows:
        windows = sessions.setdefault(r["session_name"], {})
        w = windows.setdefault(r["window_index"], {"name": "" if r["automatic-rename"] == "1" else r["window_name"],
                                                   "layout": r["window_layout"], "active": r["window_active"] == "1", "panes": []})
        pane = {"cwd": r["pane_current_path"], "active": r["pane_active"] == "1"}
        if c := claude.get(int(r["pane_pid"])):
            # Claude finds a conversation only from the folder it was started in.
            folders = [c["cwd"], r["pane_start_path"], r["pane_current_path"]]
            home = next((d for d in folders if d and re.sub(r"[^A-Za-z0-9]", "-", d) == c["dir"]), None)
            pane["claude"] = {"id": c["id"] if home else None, "cwd": home, "flags": c["flags"]}
        w["panes"].append(pane)
    return [{"name": n, "windows": list(w.values())} for n, w in sessions.items()]


def merge(old, new):
    """Forget a closed session or a finished Claude only when it is missing twice in a row,
    so that a save during shutdown cannot empty the list."""
    result = []
    current = {s["name"]: s for s in new}
    previous = {s["name"]: s for s in old}
    for s in new:
        before = previous.get(s["name"])
        if before and [len(w["panes"]) for w in before["windows"]] == [len(w["panes"]) for w in s["windows"]]:
            for wb, wn in zip(before["windows"], s["windows"]):
                for pb, pn in zip(wb["panes"], wn["panes"]):
                    known = pb.get("claude")
                    if not known or not known.get("id"):
                        continue
                    if "claude" in pn and not pn["claude"]["id"]:
                        pn["claude"] = {k: v for k, v in known.items() if k != "missing"}   # running, not known yet
                    elif "claude" not in pn and not known.get("missing"):
                        pn["claude"] = {**known, "missing": True}
        result.append(s)
    result += [{**s, "missing": True} for n, s in previous.items() if n not in current and not s.get("missing")]
    return result


def load(path):
    try:
        return json.loads(path.read_text())
    except (OSError, ValueError):
        return None


def store(path, sessions):
    private_write(path, json.dumps({"boot": boot_id(), "sessions": sessions}, indent=1, ensure_ascii=False))


def save(tmux, path):
    if shutil.which("systemctl") and run(["systemctl", "is-system-running"]).stdout.strip() == "stopping":
        return
    old = (load(path) or {}).get("sessions", [])
    store(path, merge(old, snapshot(tmux)))


def pane_command(pane, delay):
    c = pane.get("claude")
    if not c or not c.get("id") or not transcript(c["id"]):
        return []
    claude = shlex.join([claude_path(), "--resume", c["id"], *c.get("flags", [])])
    # Staggered start. When Claude ends (or can't resume) a normal shell stays open.
    return [shlex.join([SHELL, "-lic", f"sleep {delay}; {claude}; exec {shlex.quote(SHELL)} -l"])]


def restore(tmux, path):
    """Returns the names of the restored sessions."""
    data = load(path)
    if not data or same_boot(data.get("boot"), boot_id()):
        return []
    private_write(path.with_name("sessions.before-reboot.json"), json.dumps(data, indent=1, ensure_ascii=False))
    existing = set(run([*tmux, "list-sessions", "-F", "#{session_name}"]).stdout.splitlines())
    done, count = [], 0
    for s in data["sessions"]:
        if s["name"] in existing:
            continue
        target = None
        for w in s["windows"]:
            window = None
            for pane in w["panes"]:
                cwd = (pane.get("claude") or {}).get("cwd") or pane["cwd"]
                cwd = cwd if os.path.isdir(cwd) else str(Path.home())
                command = pane_command(pane, count * 2)
                count += bool(command)
                tail = ["-P", "-F", "#{session_id}: #{window_id}", "-c", cwd]
                if target is None:
                    cmd = [*tmux, "new-session", "-d", *tail, "-s", s["name"], "-x", "170", "-y", "45", *command]
                    # Outside this service's own control group, like a tmux started by hand.
                    scope = ["systemd-run", "--scope", "--quiet", "--collect"] if os.getuid() == 0 and shutil.which("systemd-run") else []
                    out = run([*scope, *cmd])
                    if out.returncode and scope:
                        out = run(cmd)
                elif window is None:
                    out = run([*tmux, "new-window", "-d", *tail, "-t", target, *command])
                else:
                    out = run([*tmux, "split-window", "-d", *tail, "-t", window, *command])
                    run([*tmux, "select-layout", "-t", window, "tiled"])   # room for the next pane
                if out.returncode or not out.stdout.strip():
                    print(f"Could not restore a pane of {s['name']}: {out.stderr.strip()}", flush=True)
                    continue
                target, window = out.stdout.split()
            if window:
                if w["name"]:
                    run([*tmux, "rename-window", "-t", window, "--", w["name"]])
                if len(w["panes"]) > 1:
                    run([*tmux, "select-layout", "-t", window, w["layout"]])
                if w["active"]:
                    run([*tmux, "select-window", "-t", window])
        if target:
            done.append(s["name"])
    if len(done) + len(existing & {s["name"] for s in data["sessions"]}) == len(data["sessions"]):
        store(path, data["sessions"])      # marks this boot as done
    return done
