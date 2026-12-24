"""Search in a whole session: the button with the magnifier.

Claude Code draws on the full screen, so tmux knows only what is visible. Its own search (Ctrl+O, then /)
knows the whole conversation, and is worked here with keys. Every key is sent only after the screen shows
that it goes to the search: in the message box the same key would write or send something.
Everything else is found in the history of tmux, in copy mode."""
import asyncio
import contextlib
import re
import unicodedata

from . import claude

COUNT = re.compile(r"(\d+) of (\d+)")
WAIT = "Claude is asking something. Answer it first."


def matches(rows, joined, text):
    """[(row, column)] of the text. rows is the history as shown, joined has the wrapped lines in one piece."""
    look = re.compile(re.escape(text), 0 if text != text.lower() else re.IGNORECASE)      # the same rule as tmux
    found, at = [], 0
    for line in joined:
        parts, size = [], 0
        while at < len(rows) and (not parts or size < len(line.rstrip())):
            parts.append(rows[at])
            size += len(rows[at])
            at += 1
        for m in look.finditer(line):
            row, col = at - len(parts), m.start()
            for part in parts[:-1]:
                if col < len(part):
                    break
                row, col = row + 1, col - len(part)
            # Marks and joiners share the cell of the letter before them.
            before = rows[row][:col] if row < len(rows) else ""
            found.append((row, sum(unicodedata.category(c) not in ("Mn", "Me", "Cf") for c in before)))
    return found


class Search:
    def __init__(self, tmux, target):
        self.tmux, self.target = tmux, target
        self.kind = None              # claude or tmux, while a search is open
        self.text, self.at, self.total = "", 0, 0
        self.queue, self.job = asyncio.Queue(), None

    # Requests come faster than they are done: only the last text counts.
    def ask(self, m, tell):
        self.queue.put_nowait((m, tell))
        if self.job is None or self.job.done():
            self.job = asyncio.create_task(self.work())
        return self.job

    async def work(self):
        while not self.queue.empty():
            m, tell = self.queue.get_nowait()
            later = [n for n, _ in self.queue._queue]
            if any("text" in n or n.get("close") for n in later) and not m.get("close"):
                continue
            try:
                if m.get("close"):
                    await self.close()
                    continue
                if "text" in m:
                    await self.find(" ".join("".join(c if c.isprintable() or c in "\u200c\u200d" else " " for c in str(m["text"])[:200]).split()))
                else:
                    await self.step(-1 if m.get("step") == "older" else 1)
                answer = {"text": self.text, "at": self.at, "total": max(self.at, self.total)}      # Claude once counted 96 of 87
            except (ValueError, OSError) as e:
                answer = {"error": str(e) or "The search failed"}
            with contextlib.suppress(Exception):      # the page may be gone
                await tell({"t": "found", **answer})

    async def send(self, *keys):
        await self.tmux("send-keys", "-t", self.target, *keys)

    async def show(self, value):
        return (await self.tmux("display-message", "-p", "-t", self.target, value))[1].rstrip("\n")

    async def footer(self):
        return claude.footer((await self.tmux("capture-pane", "-p", "-t", self.target))[1])

    async def wait(self, good, seconds=3):
        for _ in range(int(seconds / .06)):
            line = await self.footer()
            if good(line):
                return line
            await asyncio.sleep(.06)
        return ""

    async def find(self, text):
        name, alternate = (await self.show("#{pane_current_command} #{alternate_on}")).rsplit(" ", 1)
        kind = "claude" if alternate == "1" and claude.NAME.search(" " + name) else "tmux"
        if self.kind and kind != self.kind:
            self.kind = None          # the program ended in the meantime
        if not text and not self.kind:
            self.text, self.at, self.total = "", 0, 0
            return
        await (self.claude_find(text) if kind == "claude" else self.tmux_find(text))

    async def step(self, by):
        if self.text and self.total and self.kind:
            await (self.claude_step(by) if self.kind == "claude" else self.tmux_step(by))

    async def close(self):
        kind, self.kind, self.text = self.kind, None, ""
        if kind == "tmux" and await self.show("#{pane_in_mode}") == "1":
            await self.send("-X", "cancel")
        if kind == "claude":
            if claude.searching(await self.footer()):
                await self.send("Escape")
                await self.wait(claude.reading)
            if claude.reading(await self.footer()):
                await self.send("C-o")

    # Claude Code

    async def claude_open(self):
        if await self.show("#{pane_in_mode}") == "1":
            await self.send("-X", "cancel")
        line = await self.footer()
        if claude.searching(line):
            self.kind = "claude"
            return
        if not claude.reading(line):
            if claude.state((await self.tmux("capture-pane", "-p", "-t", self.target))[1]) == "ask":
                raise ValueError(WAIT)
            await self.send("C-o")
            if not await self.wait(claude.reading):
                raise ValueError("Claude Code did not open its transcript")
        self.kind = "claude"
        await self.send("/")
        if not await self.wait(claude.searching):
            raise ValueError("This version of Claude Code has no search")

    async def claude_find(self, text):
        await self.claude_open()
        await self.send("C-u")
        await self.wait(lambda line: claude.searching(line) and not COUNT.search(line) and "no matches" not in line, 1)
        self.text, self.at, self.total = text, 0, 0
        if not text or not claude.searching(await self.footer()):
            return
        await self.send("-l", "--", text)
        last = None
        for _ in range(50):
            await asyncio.sleep(.08)
            line = await self.footer()
            if line == last and claude.searching(line) and (COUNT.search(line) or "no matches" in line):
                break
            last = line
        m = COUNT.search(line)
        if m:
            self.at, self.total = map(int, re.findall(COUNT, line)[-1])

    async def claude_step(self, by):
        line = await self.footer()
        if claude.searching(line):
            await self.send("Enter")
            line = await self.wait(claude.reading)
        if not claude.reading(line) or "n/N" not in line and not COUNT.search(line):
            return await self.claude_find(self.text)      # a new size of the screen ends the search
        await self.send("n" if by > 0 else "N")
        self.at = (self.at - 1 + by) % self.total + 1
        await asyncio.sleep(.12)
        if m := COUNT.search(await self.footer()):
            self.at, self.total = int(m[1]), int(m[2])

    # Everything else

    async def tmux_find(self, text):
        size = await self.show("#{pane_width} #{pane_height}")
        if self.kind != "tmux" or size != self.size or await self.show("#{pane_in_mode}") != "1":
            if await self.show("#{pane_in_mode}") == "1":
                await self.send("-X", "cancel")
            # In one go: copy mode keeps this moment, also while the program goes on writing.
            mark = "webterm-end-of-rows"
            t = self.target
            out = (await self.tmux("copy-mode", "-t", t, ";", "capture-pane", "-p", "-N", "-S", "-", "-t", t, ";",
                                   "display-message", "-p", mark, ";", "capture-pane", "-p", "-J", "-S", "-", "-t", t))[1]
            rows, _, joined = out.partition(mark + "\n")
            self.kind, self.size = "tmux", size
            self.rows, self.joined = rows.split("\n")[:-1], joined.split("\n")[:-1]
        self.text = text
        self.found = await asyncio.to_thread(matches, self.rows, self.joined, text) if text else []
        self.at = self.total = len(self.found)
        await self.tmux_go()

    async def tmux_step(self, by):
        if await self.show("#{pane_in_mode} #{pane_width} #{pane_height}") != "1 " + self.size:
            newer = self.total - self.at          # a new size moves the rows: find them again, keep the place
            await self.tmux_find(self.text)
            if not self.total:
                return
            self.at = max(1, self.total - newer)
        self.at = (self.at - 1 + by) % self.total + 1
        await self.tmux_go()

    async def tmux_go(self):
        if not self.total:
            return await self.send("-X", "history-bottom")
        row, col = self.found[self.at - 1]
        height = int(self.size.split()[1])
        history = max(0, len(self.rows) - height)
        back = max(0, min(history, history - row + height // 2))      # in the middle, not under the search bar
        down = row - history + back

        async def go(col):
            keys = [["goto-line", str(back)], ["top-line"]]
            keys += [["-N", str(down), "cursor-down"]] if down else []
            keys += [["-N", str(col), "cursor-right"]] if col else []
            await self.tmux(*[a for k in keys for a in ("send-keys", "-t", self.target, "-X", *k, ";")][:-1])
        # tmux colors the matches only when it searches itself: so let it find this one.
        await go(col + 1)
        await self.send("-X", "search-backward-text", self.text)
        if await self.show("#{scroll_position} #{copy_cursor_x} #{copy_cursor_y}") != f"{back} {col} {down}":
            await go(col)
