"""Give the Claude Code session in a pane the same name as its tab, with its own /rename command.

It types in the message box, so it is careful: it needs to see the box, sets a draft aside with
Ctrl+S (Claude Code puts it back after the command), and presses Enter only when the box holds
the command and nothing else."""
import asyncio
import re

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
