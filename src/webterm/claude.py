"""What WebTerm asks of Claude Code: the name of a session and the usage of the plan.

rename() gives the session in a pane the same name as its tab, with the /rename command. It types in the message box, so it is careful: it needs to see the box, sets a draft aside with
Ctrl+S (Claude Code puts it back after the command), and presses Enter only when the box holds
the command and nothing else."""
import asyncio
import contextlib
import datetime
import os
import re
import shutil
from pathlib import Path

CODES = re.compile(r"\x1b\[[0-9;:]*m")
HINT = re.compile(r"\x1b\[2m.*?(?:\x1b\[(?:0|22)?m|$)")      # the grey example in an empty box


def message_box(screen):
    """The text in the message box, or None when there is no box, such as in a menu or a question."""
    lines = screen.splitlines()
    plain = [CODES.sub("", line) for line in lines]
    for i in range(len(lines) - 1, 0, -1):
        if plain[i].startswith("❯") and plain[i - 1].startswith("───"):
            end = next((n for n in range(i + 1, len(lines)) if plain[n].startswith("───")), None)
            if end is None:
                return None
            return "\n".join(CODES.sub("", HINT.sub("", line))[1:].strip() for line in lines[i:end]).strip()
    return None


async def rename(tmux, sid, name):
    """True when done, False when this is not a good moment."""
    pane, command = sid + ":", "/rename " + " ".join(name.split())

    async def screen():
        return (await tmux("capture-pane", "-e", "-p", "-t", pane))[1]

    async def wait(good):
        for _ in range(15):
            box = message_box(await screen())
            if box is not None and good(box):
                return True
            await asyncio.sleep(.1)
        return False

    now = await screen()
    draft = message_box(now)
    # Claude Code keeps only one draft aside: do not replace an older one.
    if draft is None or draft and "draft stashed" in CODES.sub("", now):
        return False
    _, mode, _ = await tmux("display-message", "-p", "-t", pane, "#{pane_in_mode}")
    if mode.strip() == "1":
        await tmux("send-keys", "-t", pane, "-X", "cancel")
    if draft:
        await tmux("send-keys", "-t", pane, "C-s")
        if not await wait(lambda box: not box):
            return False
    await tmux("send-keys", "-t", pane, "-l", "--", command)
    if not await wait(lambda box: "".join(box.split()) == "".join(command.split())):
        return False
    await tmux("send-keys", "-t", pane, "Enter")
    return await wait(lambda box: not box.startswith("/rename"))


LIMIT = re.compile(r"^Current (session|week \(all models\)): (\d+(?:\.\d+)?)% used(?:.*? resets (.+?) \(UTC\))?", re.M)


def reset_time(text, now):
    """Seconds since 1970 for a time such as "Dec 28, 11pm" or "3:30pm" (UTC), the next one after now."""
    m = re.fullmatch(r"(?:(\w{3}) (\d+)(?:, \d{4})?(?:,| at) )?(\d+)(?::(\d+))?(am|pm)", text or "")
    if not m:
        return None
    month, day, hour, minute, half = m.groups()
    hour = int(hour) % 12 + (12 if half == "pm" else 0)
    at = now.replace(hour=hour, minute=int(minute or 0), second=0, microsecond=0)
    try:
        if month:
            at = at.replace(month="JanFebMarAprMayJunJulAugSepOctNovDec".index(month) // 3 + 1, day=int(day))
            if (now - at).days > 180:
                at = at.replace(year=at.year + 1)
        elif at < now:
            at += datetime.timedelta(days=1)
    except ValueError:
        return None
    return int(at.timestamp())


def read_usage(text, now=None):
    """{"session": {"used": 9, "resets": 1766487600}, "week": {...}}, empty without a plan that has limits."""
    now = now or datetime.datetime.now(datetime.timezone.utc)
    return {name.split()[0]: {"used": round(float(used)), "resets": reset_time(at, now)} for name, used, at in LIMIT.findall(text)}


async def usage():
    """Ask Claude Code itself. /usage is answered without the model, so it costs nothing."""
    program = shutil.which("claude", path=os.pathsep.join([os.environ.get("PATH", ""), str(Path.home() / ".local/bin"), "/usr/local/bin", "/opt/homebrew/bin"]))
    if not program:
        return {}
    p = await asyncio.create_subprocess_exec(
        program, "-p", "/usage", "--no-session-persistence", "--strict-mcp-config", "--safe-mode", cwd=Path.home(), env={**os.environ, "TZ": "UTC"},
        stdin=asyncio.subprocess.DEVNULL, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL)
    try:
        out, _ = await asyncio.wait_for(p.communicate(), 30)
    except asyncio.TimeoutError:
        return {}
    finally:
        if p.returncode is None:
            with contextlib.suppress(ProcessLookupError):
                p.kill()
            await p.wait()
    return read_usage(out.decode(errors="replace"))
