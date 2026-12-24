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


NAME = re.compile(r" (claude|\d+\.\d+\.\d+)$")      # on a Mac the program can show up under its version number


def footer(screen):
    """What stands under the last line across the screen. On a narrow one it can take two rows."""
    lines = screen.rstrip().splitlines()
    start = max((i + 1 for i, line in enumerate(lines[-4:], max(0, len(lines) - 4)) if line.startswith("───")), default=len(lines) - 1)
    return " ".join([lines[start], *(line.strip() for line in lines[start + 1:])]) if 0 <= start < len(lines) else ""


def reading(footer):
    """Does it belong to the transcript (Ctrl+O)?"""
    return footer.startswith("  Showing detailed transcript")


def searching(footer):
    return footer.startswith("  ⌕ ")


WORKING = re.compile(r"[·✢✳*∗✶✻✽] \S.*…(?: \(.*)?$")      # "✽ Thinking… (12s · 1k tokens)"


def state(screen):
    """busy, ask or idle, from what a session shows. None while it shows the transcript, which does not tell."""
    lines = [line.rstrip() for line in screen.splitlines() if line.strip()]
    if reading(footer(screen)) or searching(footer(screen)):
        return None
    # Only the footer and the line with the star count: the conversation itself may contain such words.
    end = " ".join(lines[-3:]).lower()
    if "esc to interrupt" in end:
        return "busy"
    if "esc to cancel" in end:
        return "ask"
    # The footer drops its hint while there is a draft in the message box. The star stays, at the very
    # left, where the conversation has no text.
    return "busy" if any(WORKING.match(line) for line in lines[-30:]) else "idle"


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


def box_rows(screen):
    """The rows between the last two lines of the screen, also of a long message whose start is not visible."""
    lines = screen.splitlines()
    edges = [i for i, line in enumerate(lines) if CODES.sub("", line).startswith("───")]
    return [CODES.sub("", HINT.sub("", line)) for line in lines[edges[-2] + 1:edges[-1]]] if len(edges) > 1 else None


async def clear(tmux, pane):
    """Empty the message box, whose visible text is selected. Claude Code selects only what it shows,
    so the rest of a long message goes line by line."""
    async def rows():
        return box_rows((await tmux("capture-pane", "-e", "-p", "-t", pane))[1])

    await tmux("send-keys", "-t", pane, "BSpace")
    before, same = None, 0
    for _ in range(100):
        await asyncio.sleep(.08)
        now = await rows()
        if now is None or not "".join(now).strip("❯ \xa0"):
            return
        same = same + 1 if now == before else 0
        if same == 3:
            return
        before = now
        await tmux("send-keys", "-t", pane, *["C-u"] * 20, *["C-k"] * 20)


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
