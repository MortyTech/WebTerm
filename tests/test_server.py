"""Runs the real program with a private tmux and talks to it like a browser."""
import http.client, json, os, shutil, socket, subprocess, sys, time

import pytest
from websockets.exceptions import InvalidStatus
from websockets.sync.client import connect

PASSWORD = "test-password-123"
PNG = b"\x89PNG\r\n\x1a\n" + b"0" * 40


class App:
    def __init__(self, home):
        with socket.socket() as s:
            s.bind(("127.0.0.1", 0))
            self.port = s.getsockname()[1]
        self.origin, self.cookie = f"http://localhost:{self.port}", ""
        self.name = f"webterm-test-{self.port}"
        self.env = {**os.environ, "WEBTERM_HOME": str(home), "WEBTERM_TMUX_SOCKET": self.name, "SHELL": "/bin/sh", "PS1": "$ "}
        self.env.pop("TMUX", None)
        self.home = home

    def cli(self, *args, **kw):
        return subprocess.run([sys.executable, "-m", "webterm", *args], env=self.env, capture_output=True, text=True, timeout=20, **kw)

    def tmux(self, *args):
        return subprocess.run(["tmux", "-u", "-L", self.name, *args], env=self.env, capture_output=True, text=True).stdout

    def start(self):
        self.process = subprocess.Popen([sys.executable, "-m", "webterm", "--listen", f"localhost:{self.port}"], env=self.env, stdin=subprocess.DEVNULL)
        for _ in range(100):
            try:
                return self.call("GET", "/")
            except OSError:
                time.sleep(0.1)
        raise RuntimeError("did not start")

    def stop(self):
        self.process.terminate()
        self.process.wait(10)

    def call(self, method, path, body=None, origin=None, raw=None):
        c = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        headers = {"Host": f"localhost:{self.port}", "Cookie": self.cookie, "Origin": origin or self.origin}
        c.request(method, path, raw if raw is not None else json.dumps(body) if body is not None else None, headers)
        r = c.getresponse()
        data = r.read()
        if r.getheader("Set-Cookie"):
            self.cookie = r.getheader("Set-Cookie").split(";")[0]
        return r.status, data, r

    def login(self):
        assert self.call("POST", "/api/login", {"password": PASSWORD})[0] == 200

    def terminal(self, sid, **kw):
        headers = {"Cookie": self.cookie}
        return connect(f"ws://localhost:{self.port}/ws?id={sid}&cols=90&rows=25", origin=kw.get("origin", self.origin), additional_headers=headers)


@pytest.fixture
def app(tmp_path):
    a = App(tmp_path / "home")
    assert a.cli("password", input=PASSWORD + "\n").returncode == 0
    a.start()
    yield a
    a.stop()
    a.tmux("kill-server")


def read_until(ws, text, seconds=6):
    seen, end = "", time.time() + seconds
    while text not in seen and time.time() < end:
        try:
            m = ws.recv(timeout=0.5)
        except TimeoutError:
            continue
        seen += m.decode(errors="replace") if isinstance(m, bytes) else ""
    return seen


def test_access(app):
    assert app.call("GET", "/api/sessions")[0] == 401
    assert app.call("POST", "/api/login", {"password": PASSWORD}, origin="http://evil.example")[0] == 403
    assert app.call("GET", "/static/../config.json")[0] in (401, 404)
    assert app.call("GET", "/static/%2e%2e/config.py")[0] == 404
    with pytest.raises(InvalidStatus):
        app.terminal("$0")
    status, _, r = app.call("GET", "/")
    assert status == 200 and "frame-ancestors 'none'" in r.getheader("Content-Security-Policy")
    app.login()
    with pytest.raises(InvalidStatus):
        app.terminal("$0", origin="http://evil.example")
    assert app.call("POST", "/api/logout", {})[0] == 200
    assert app.call("GET", "/api/sessions")[0] == 401


def test_login_is_limited(app):
    codes = [app.call("POST", "/api/login", {"password": "wrong"})[0] for _ in range(9)]
    assert codes == [401] * 8 + [429]


def test_terminal(app):
    app.login()
    status, data, _ = app.call("POST", "/api/sessions", {"action": "new", "name": "کار one"})
    sid = json.loads(data)["id"]
    assert status == 200
    with app.terminal(sid) as ws:
        first = json.loads(ws.recv(timeout=5))
        assert first["t"] == "tmux" and 200 < first["version"] < 1000
        read_until(ws, "$ ")                              # older tmux drops what is typed before it is ready
        ws.send("echo سلام-$((40+2)); stty size\r".encode())
        seen = read_until(ws, "24 90")
        assert "سلام" in seen and "-42" in seen and "24 90" in seen     # tmux may move the cursor in between
        ws.send(json.dumps({"t": "size", "cols": 70, "rows": 20}))
        time.sleep(0.5)
        ws.send(b"stty size\r")
        assert "19 70" in read_until(ws, "19 70")
        ws.send(b"seq 200\r")
        read_until(ws, "200")
        ws.send(json.dumps({"t": "scroll", "lines": 10, "col": 1, "row": 1}))
        time.sleep(0.8)
        assert app.tmux("display-message", "-p", "#{pane_in_mode} #{scroll_position}").split() == ["1", "10"]
        ws.send("not json")
        ws.send(json.dumps({"t": "size"}))
    time.sleep(0.5)
    assert app.tmux("list-clients") == ""                 # leaving detaches
    assert [s["name"] for s in json.loads(app.call("GET", "/api/sessions")[1])] == ["کار one"]
    assert app.call("POST", "/api/sessions", {"action": "rename", "id": sid, "name": "a:b"})[0] == 400
    assert app.call("POST", "/api/sessions", {"action": "kill", "id": sid})[0] == 200
    assert json.loads(app.call("GET", "/api/sessions")[1]) == []


def test_images(app):
    app.login()
    status, data, _ = app.call("POST", "/api/upload", raw=PNG)
    path = json.loads(data)["path"]
    assert status == 200 and open(path, "rb").read() == PNG and os.stat(path).st_mode & 0o777 == 0o600
    assert app.call("POST", "/api/upload", raw=b"<script>")[0] == 415


def test_restore_after_reboot(app, tmp_path):
    work = tmp_path / "work"
    work.mkdir()
    app.tmux("-f", "/dev/null", "new-session", "-d", "-s", "یک", "-c", str(work))
    app.tmux("split-window", "-t", "یک", "-c", "/")
    code = "import webterm.sessions as s, webterm.server as v, webterm.config as c; s.save(v.TMUX, c.SESSIONS)"
    subprocess.run([sys.executable, "-c", code], env=app.env, check=True)
    app.stop()
    app.tmux("kill-server")
    f = app.home / "sessions.json"
    assert f.stat().st_mode & 0o777 == 0o600
    data = json.loads(f.read_text())
    app.start()
    assert app.tmux("list-sessions") == ""                # same boot: nothing comes back
    app.stop()
    f.write_text(json.dumps({**data, "boot": "earlier"}))
    app.start()
    panes = app.tmux("list-panes", "-a", "-F", "#{session_name} #{pane_current_path}").splitlines()
    assert sorted(panes) == sorted([f"یک {os.path.realpath(work)}", "یک /"])


@pytest.mark.parametrize("address", ["localhost", "0.0.0.0"])
def test_other_devices_connect_only_when_asked(tmp_path, address):
    a = App(tmp_path / "home")
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
        try:
            s.connect(("192.0.2.1", 9))
        except OSError:
            pytest.skip("no network")
        ip = s.getsockname()[0]
    a.cli("password", input=PASSWORD + "\n")
    p = subprocess.Popen([sys.executable, "-m", "webterm", "--listen", f"{address}:{a.port}"], env=a.env, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, text=True)
    try:
        said = p.stdout.readline() + (p.stdout.readline() if address == "0.0.0.0" else "")
        assert f"http://localhost:{a.port}" in said and (f"http://{ip}:{a.port}" in said) == (address == "0.0.0.0")
        for _ in range(100):
            try:
                a.call("GET", "/")
                break
            except OSError:
                time.sleep(0.1)
        c = http.client.HTTPConnection(ip, a.port, timeout=5)
        if address == "localhost":
            with pytest.raises(OSError):
                c.request("GET", "/")
            return
        for origin, status in ((f"http://{ip}:{a.port}", 200), ("http://evil.example", 403)):
            c.request("POST", "/api/login", json.dumps({"password": PASSWORD}), {"Origin": origin})
            r = c.getresponse()
            r.read()
            assert r.status == status
    finally:
        p.terminate()
        p.wait()


def test_without_a_password(tmp_path):
    a = App(tmp_path / "home")
    p = subprocess.Popen([sys.executable, "-m", "webterm", "--no-password", "--listen", f"localhost:{a.port}"], env=a.env, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, text=True)
    try:
        p.stdout.readline()
        assert "No password" in p.stdout.readline()
        for _ in range(100):
            try:
                a.call("GET", "/")
                break
            except OSError:
                time.sleep(0.1)
        assert b'<button id="logout" hidden>' in a.call("GET", "/")[1]
        assert a.call("GET", "/api/sessions")[0] == 200
        status, data, _ = a.call("POST", "/api/sessions", {"action": "new", "name": "free"})
        assert status == 200
        sid = a.tmux("list-sessions", "-F", "#{session_id}").strip()
        with a.terminal(sid) as ws:
            read_until(ws, "$ ")
            ws.send(b"echo o''k-free\r")
            assert "ok-free" in read_until(ws, "ok-free")
        assert a.call("POST", "/api/sessions", {}, origin="http://evil.example")[0] == 403
        with pytest.raises(InvalidStatus):
            a.terminal(sid, origin="http://evil.example")
        for host, status in ((f"evil.example:{a.port}", 403), (f"127.0.0.1:{a.port}", 200)):     # a website's name that points here
            c = http.client.HTTPConnection("127.0.0.1", a.port, timeout=5)
            c.request("GET", "/api/notes", headers={"Host": host, "Origin": f"http://{host}"})
            assert c.getresponse().status == status
    finally:
        p.terminate()
        p.wait()
        a.tmux("kill-server")
    assert "--no-password" in a.cli("--listen", f"0.0.0.0:{a.port}").stderr       # not opened to others by accident
    assert json.loads((a.home / "config.json").read_text())["host"] == "localhost"
    assert a.cli("password", input=PASSWORD + "\n").returncode == 0
    a.start()
    try:
        assert a.call("GET", "/api/sessions")[0] == 401
    finally:
        a.stop()


@pytest.mark.parametrize("scheme, host, ok", [
    ("http", "localhost:7443", True), ("http", "[::1]:7443", True), ("http", "10.0.0.5:7443", True), ("http", "evil.example:7443", False),
    ("http", "evil.example", False), ("http", "", False), ("http", "a:b:c", False), ("https", "terminal.example.com", True), ("https", "evil.example:7443", False)])
def test_own_name(scheme, host, ok):
    from webterm.config import own_name
    assert own_name(host, {"scheme": scheme, "host": "localhost", "port": 7443}) == ok


def test_command_line(tmp_path):
    a = App(tmp_path / "home")
    assert all(option in a.cli("--help").stdout for option in ("--listen", "--behind-https", "--no-password"))
    assert "not on this device" in a.cli("--listen", "example.com:8080").stderr
    assert "password" in a.cli("--listen", "0.0.0.0:8080", input="").stderr.lower()        # never open without one
    assert "name:port" in a.cli("--listen", "nonsense").stderr
    assert "at least 12" in a.cli("password", input="short\n").stderr
    assert not (a.home / "config.json").exists()


# Draws the same message box as Claude Code: Ctrl+S sets a draft aside, a command brings it back.
CLAUDE = r'''
import os, sys, tty
tty.setraw(0)
text, aside, name, menu = sys.argv[1], "", "", sys.argv[2:] == ["menu"]
def draw():
    box = ["Choose", "❯ 1. one", "  2. two"] if menu else ["─" * 30 + " " + name + " ─", "❯ " + (text or "\x1b[2mTry this\x1b[0m"), "─" * 40, "  auto mode"]
    sys.stdout.write("\x1b[2J\x1b[H" + "\r\n".join(["● an answer", "draft stashed" if aside else "", *box])); sys.stdout.flush()
draw()
while True:
    for c in os.read(0, 4096).decode():
        if c == "\x13": text, aside = ("", text) if text else (aside, "")
        elif c == "\r":
            open(os.environ["GOT"], "a").write(text + "\n")
            name, text, aside = text.removeprefix("/rename "), aside, ""
        else: text += c
    draw()
'''


# A Mac shows the name of the program file, whatever it calls itself. So there the fake needs a file named claude.
LAUNCHER = r'''
#include <spawn.h>
#include <sys/wait.h>
extern char **environ;
int main(int n, char **args) {
    pid_t pid;
    if (n < 2 || posix_spawn(&pid, args[1], 0, 0, args + 1, environ)) return 1;
    return waitpid(pid, 0, 0) < 0;
}
'''


def named_claude(folder):
    """The start of a shell command that runs a program under the name claude."""
    if sys.platform != "darwin":
        return "exec -a claude"
    subprocess.run(["cc", "-x", "c", "-", "-o", str(folder / "claude")], input=LAUNCHER, text=True, check=True)
    return f"exec {folder / 'claude'}"


@pytest.mark.parametrize("draft, more, done, sent, left", [
    ("", "", True, "/rename نام new\n", "Try this"),
    ("half a message", "", True, "/rename نام new\n", "half a message"),
    ("older", "\x13newer", False, "", "newer"),          # only one draft can be set aside
    ("", "menu", False, "", "❯ 1. one"),
])
def test_claude_gets_the_name_of_the_tab(app, tmp_path, draft, more, done, sent, left):
    app.login()
    program, got = tmp_path / "claude.py", tmp_path / "got"
    program.write_text(CLAUDE), got.write_text("")
    mode = "menu" if more == "menu" else ""
    app.tmux("-f", "/dev/null", "new-session", "-d", "-s", "old", "-x", "100", "-y", "24",
             f"GOT='{got}' LANG=C.UTF-8 exec bash -c \"{named_claude(tmp_path)} {sys.executable} {program} '{draft}' {mode}\"")
    time.sleep(1)
    if more and not mode:
        app.tmux("send-keys", "-t", "old", "-l", more)
        time.sleep(0.3)
    sid = json.loads(app.call("GET", "/api/sessions")[1])[0]["id"]
    status, data, _ = app.call("POST", "/api/sessions", {"action": "rename", "id": sid, "name": "نام new"})
    assert (status, json.loads(data)["claude"]) == (200, done)
    assert got.read_text() == sent
    screen = app.tmux("capture-pane", "-p", "-t", sid)
    assert left in screen and app.tmux("display-message", "-p", "-t", sid, "#{session_name}").strip() == "نام new"


def test_a_shell_gets_no_command(app):
    app.login()
    sid = json.loads(app.call("POST", "/api/sessions", {"action": "new", "name": "one"})[1])["id"]
    data = json.loads(app.call("POST", "/api/sessions", {"action": "rename", "id": sid, "name": "two"})[1])
    assert "claude" not in data and "/rename" not in app.tmux("capture-pane", "-p", "-t", sid)


def test_usage(tmp_path):
    import datetime
    from webterm.claude import read_usage
    utc = datetime.timezone.utc
    now, at = datetime.datetime(2026, 12, 30, 20, 15, tzinfo=utc), lambda *a: int(datetime.datetime(*a, tzinfo=utc).timestamp())
    text = ("You are currently using your subscription\n\nCurrent session: 9% used · 4h 54m of 5h · resets 11:30pm (UTC)\n"
            "Current week (all models): 72.6% used · day 2 of 7 · resets Jan 4, 11am (UTC)\nCurrent week (Fable): 0% used · resets Jan 4, 11am (UTC)\n")
    assert read_usage(text, now) == {"session": {"used": 9, "resets": at(2026, 12, 30, 23, 30)}, "week": {"used": 73, "resets": at(2027, 1, 4, 11)}}
    assert read_usage("Current session: 0% used\n", now) == {"session": {"used": 0, "resets": None}}
    assert read_usage("Total cost: $0.12", now) == {}


def test_state():
    from webterm.claude import state
    box = "\n{0}\n❯ {1}\n{0}\n  auto mode on{2}\n"
    line, star = "─" * 40, "● Running 1 command…\n\n✽ Perambulating… (3m 29s · ↓ 6.8k tokens)\n"
    assert state(star + box.format(line, "", " · esc to interrupt")) == "busy"
    assert state(star + box.format(line, "a draft hides the hint", "")) == "busy"
    assert state("· Thinking…\n  ⎿  Tip: something" + box.format(line, "draft", "")) == "busy"
    assert state("● Done\n\n✻ Cooked for 7m 29s · done 11:18 PM\n" + box.format(line, "draft", "")) == "idle"
    assert state("● I saw this:\n  ✽ Perambulating… (3s)\n❯ * more…\n" + box.format(line, "", "")) == "idle"
    assert state(star + "─" * 40 + "\n  Showing detailed transcript · ctrl+…65 of\n                                     65\n") is None
    assert state("● Done\n" + "─" * 40 + "\n  ⌕ nginx      3 of 7 · enter to keep · esc to cancel\n") is None
    assert state("Do you want to proceed?\n❯ 1. Yes\n  2. No\n\n Esc to cancel") == "ask"


def ask(ws, **m):
    ws.send(json.dumps({"t": "find", **m}))
    end = time.time() + 12
    while time.time() < end:
        try:
            got = ws.recv(timeout=1)
        except TimeoutError:
            continue
        if isinstance(got, str) and json.loads(got)["t"] == "found":
            return json.loads(got)
    raise AssertionError("no answer")


def test_search_in_a_shell(app):
    app.login()
    app.tmux("-f", "/dev/null", "new-session", "-d", "-s", "log", "-x", "40", "-y", "12", "env PS1='$ ' sh")
    app.tmux("send-keys", "-t", "log", "clear; seq 100; printf '%s\\n' 'first needle' '" + "x" * 37 + "needle' 'سلام می‌خواهم Needle'; seq 60", "Enter")
    time.sleep(0.6)
    app.tmux("send-keys", "-t", "log", "-l", "half typed")
    sid = json.loads(app.call("GET", "/api/sessions")[1])[0]["id"]
    line = lambda: app.tmux("display-message", "-p", "-t", "log", "#{pane_in_mode} #{copy_cursor_x} #{copy_cursor_line}").strip()
    with connect(f"ws://localhost:{app.port}/ws?id={sid}&cols=40&rows=13", origin=app.origin, additional_headers={"Cookie": app.cookie}) as ws:
        time.sleep(0.5)
        seen = []
        for m in ({"text": "needle"}, {"step": "older"}, {"step": "older"}, {"step": "newer"}):
            r = ask(ws, **m)
            seen.append((r["at"], r["total"], line()))
        # Also the word that is split at the edge. The older ones are the lines of the command itself, or gone with clear.
        top = seen[0][1]
        assert [s[0] for s in seen] == [top, top - 1, top - 2, top - 1]
        assert seen[0][2] == "1 13 سلام می‌خواهم Needle" and seen[1][2].startswith("1 37 xxxx") and seen[2][2] == "1 6 first needle" and seen[3] == seen[1]
        assert (ask(ws, text="می‌خواهم")["total"], line().split(" ")[1]) == (2, "5")      # in the command and in what it wrote
        assert ask(ws, text="no such text")["total"] == 0
        ws.send(json.dumps({"t": "find", "close": True}))
        time.sleep(0.5)
        assert line() == "0" and "half typed" in app.tmux("capture-pane", "-p", "-t", "log")
        ask(ws, text="needle")
    time.sleep(1)
    assert line() == "0"                                  # leaving the page ends the search too


# Claude Code with its transcript: Ctrl+O opens it, / searches, Enter keeps the search, N and n go through it.
TRANSCRIPT = r'''
import os, sys, tty
tty.setraw(0)
view, text, box, at, question = "chat", "", "draft", 0, len(sys.argv) > 1
def draw():
    n = 7 if text == "needle" else 0
    foot = {"chat": "  auto mode", "read": "  Showing detailed transcript · ctrl+o to toggle", "keep": f"  Showing detailed transcript · n/N to navigate {at} of {n}",
            "type": "  ⌕ " + (f"{text}   " + (f"{at} of {n}" if n else "no matches") if text else "Search transcript…") + " · esc to cancel"}[view]
    rows = ["Do you want to?", "❯ 1. Yes", " Esc to cancel"] if question else ["an answer", "─" * 40, *(["❯ " + box, "─" * 40] if view == "chat" else []), foot]
    sys.stdout.write("\x1b[?1049h\x1b[2J\x1b[H" + "\r\n".join(rows)); sys.stdout.flush()
draw()
while True:
    for c in os.read(0, 4096).decode():
        if question: open(os.environ["GOT"], "a").write(repr(c))
        elif c == "\x0f": view = "read" if view == "chat" else "chat"
        elif view == "chat": box += c
        elif view == "type":
            if c == "\r": view = "keep"
            elif c == "\x1b": view = "read"
            elif c == "\x15": text = ""
            else: text += c; at = 7
        elif c == "/": view, text = "type", ""
        elif c in "nN": at = (at - 1 + (1 if c == "n" else -1)) % 7 + 1
    draw()
'''


@pytest.mark.parametrize("question", ["", "question"])
def test_search_in_claude(app, tmp_path, question):
    app.login()
    program, got = tmp_path / "claude.py", tmp_path / "got"
    program.write_text(TRANSCRIPT), got.write_text("")
    app.tmux("-f", "/dev/null", "new-session", "-d", "-s", "cc", "-x", "100", "-y", "24",
             f"GOT='{got}' LANG=C.UTF-8 exec bash -c \"{named_claude(tmp_path)} {sys.executable} {program} {question}\"")
    time.sleep(1)
    sid = json.loads(app.call("GET", "/api/sessions")[1])[0]["id"]
    screen = lambda: app.tmux("capture-pane", "-p", "-t", "cc")
    with app.terminal(sid) as ws:
        first = ask(ws, text="needle")
        if question:
            assert "Answer it first" in first["error"] and got.read_text() == ""     # no key went to the question
            return
        seen = [first, ask(ws, step="older"), ask(ws, step="older"), ask(ws, step="newer"), ask(ws, text="other"), ask(ws, text="needle")]
        assert [(r["at"], r["total"]) for r in seen] == [(7, 7), (6, 7), (5, 7), (6, 7), (0, 0), (7, 7)]
        app.tmux("send-keys", "-t", "cc", "Escape")
        time.sleep(0.3)
        app.tmux("send-keys", "-t", "cc", "C-o")          # closed by hand: the next key must not go to the message box
        time.sleep(0.3)
        assert ask(ws, step="older")["total"] == 7
    time.sleep(1)
    assert "❯ draft\n" in screen()                        # closed with the page, and the draft is as it was


def test_notes(app):
    assert app.call("GET", "/api/notes")[0] == 401
    app.login()
    first = json.loads(app.call("GET", "/api/notes")[1])
    assert first["text"] == ""
    status, data, _ = app.call("POST", "/api/notes", {"text": "یادداشت\nline 2 \r end", "base": first["version"]})
    second = json.loads(data)["version"]
    assert status == 200 and json.loads(app.call("GET", "/api/notes")[1]) == {"text": "یادداشت\nline 2 \r end", "version": second}
    status, data, _ = app.call("POST", "/api/notes", {"text": "from an old page", "base": first["version"]})
    assert status == 409 and json.loads(data)["text"].startswith("یادداشت")
    assert app.call("POST", "/api/notes", {"text": "", "base": second})[0] == 200
    assert [f.name for f in app.home.glob("notes*")] == ["notes.txt"] and (app.home / "notes.txt").stat().st_mode & 0o777 == 0o600
    assert app.call("POST", "/api/notes", {"text": 5, "base": second})[0] == 400
    assert app.call("POST", "/api/notes", {"text": "x" * 1100000, "base": ""})[0] == 413
