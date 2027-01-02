"""The web server: login, tmux sessions, images and one terminal per WebSocket.

Every browser tab is one `tmux attach` client on a pty. Drawing (and all
right-to-left handling) happens in static/app.js.
"""
import asyncio, contextlib, fcntl, hashlib, json, os, pty, re, secrets
import signal, struct, termios, threading, time
from pathlib import Path

from starlette.applications import Starlette
from starlette.requests import HTTPConnection
from starlette.responses import FileResponse, HTMLResponse, JSONResponse
from starlette.routing import Mount, Route, WebSocketRoute
from starlette.staticfiles import StaticFiles
from starlette.websockets import WebSocketDisconnect

from . import claude
from . import config as settings
from . import notes
from . import search
from . import sessions as saved_sessions
from . import correct, voice

STATIC = Path(__file__).resolve().parent / "static"
SOCKET = os.environ.get("WEBTERM_TMUX_SOCKET")      # for tests
TMUX = ["tmux", "-u"] + (["-L", SOCKET] if SOCKET else [])
IMAGE_MAX = 20 * 1024 * 1024
IMAGE_DAYS = 30
COOKIE = "webterm"
LOGIN_SECONDS = 7 * 86400
NAME_OK = re.compile(r"^[^:.\x00-\x1f]{1,60}$")
PAGE_HEADERS = {
    "Content-Security-Policy": "default-src 'self'; style-src 'self' 'unsafe-inline'; "
                               "img-src 'self' data:; frame-ancestors 'none'",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "Cache-Control": "no-cache",
}

logins = {}      # sha256(token) -> expiry
failures = {}    # ip -> [timestamps]
sockets = set()
closing = set()  # searches that are still being closed
states = {}      # session id -> busy | ask | idle
usage = {}       # how much of the Claude plan is used: session and week
USAGE_SECONDS = 60
notes_lock = asyncio.Lock()


def digest(token):
    return hashlib.sha256((token or "").encode()).hexdigest()


class Guard:
    """Checks where a request comes from and the login, before anything else runs."""

    def __init__(self, app, config):
        self.app, self.config, self.scheme = app, config, config["scheme"]

    def logged_in(self, c):
        return not settings.needs_login(self.config) or logins.get(digest(c.cookies.get(COOKIE)), 0) > time.time()

    async def __call__(self, scope, receive, send):
        if scope["type"] not in ("http", "websocket"):
            return await self.app(scope, receive, send)
        c, path, ws = HTTPConnection(scope), scope["path"], scope["type"] == "websocket"
        problem = None
        if (ws or scope["method"] not in ("GET", "HEAD")) and c.headers.get("origin") != f"{self.scheme}://{c.headers.get('host')}":
            problem = JSONResponse({"error": "Bad origin"}, 403)
        elif not settings.needs_login(self.config) and not settings.own_name(c.headers.get("host"), self.config):
            problem = JSONResponse({"error": "Without a password, open WebTerm by its IP or as localhost"}, 403)
        elif not (path in ("/", "/api/login") or path.startswith("/static/")) and not self.logged_in(c):
            problem = JSONResponse({"error": "Login required"}, 401)
        if problem and ws:
            await receive()
            return await send({"type": "websocket.close", "code": 1008})     # refused with HTTP 403
        if problem:
            return await problem(scope, receive, send)

        async def send_with_headers(message):
            if message["type"] == "http.response.start":
                message["headers"] = [*message["headers"], *((k.lower().encode(), v.encode()) for k, v in PAGE_HEADERS.items())]
            await send(message)
        await self.app(scope, receive, send if ws else send_with_headers)


async def read_json(request, limit=65536):
    data = bytearray()
    async for chunk in request.stream():
        data += chunk
        if len(data) > limit:
            return None
    try:
        body = json.loads(data)
    except ValueError:
        return None
    return body if isinstance(body, dict) else None


async def tmux(*args, stdin=None):
    p = await asyncio.create_subprocess_exec(
        *TMUX, *args, stdin=asyncio.subprocess.PIPE if stdin is not None else asyncio.subprocess.DEVNULL,
        stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE)
    out, err = await p.communicate(stdin)
    return p.returncode, out.decode(errors="replace"), err.decode(errors="replace").strip()


async def tmux_version():
    """304 for "3.4", "3.4a" or "next-3.4". The running tmux server counts, not the program on the disk."""
    _, out, _ = await tmux("display-message", "-p", "#{version}")
    m = re.search(r"(\d+)\.(\d+)", out)
    return int(m[1]) * 100 + int(m[2]) if m else 304


async def index(request):
    if settings.needs_login(request.app.state.config):
        return FileResponse(STATIC / "index.html")
    page = (STATIC / "index.html").read_text(encoding="utf-8")
    return HTMLResponse(page.replace('<button id="logout"', '<button id="logout" hidden'))


async def login(request):
    ip, now = request.client.host if request.client else "", time.time()
    recent = [t for t in failures.get(ip, []) if now - t < 300]
    if len(recent) >= 8:
        return JSONResponse({"error": "Too many attempts. Wait 5 minutes."}, 429)
    # Count the attempt before the slow hash, so parallel guesses are limited too.
    failures[ip] = recent + [now]
    body = await read_json(request)
    if not body or not isinstance(body.get("password"), str):
        return JSONResponse({"error": "Bad request"}, 400)
    config = request.app.state.config
    if not await asyncio.to_thread(settings.check_password, body["password"], config["password"]):
        return JSONResponse({"error": "Wrong password"}, 401)
    failures.pop(ip, None)
    for key in [k for k, expiry in logins.items() if expiry < now]:
        del logins[key]
    token = secrets.token_urlsafe(32)
    logins[digest(token)] = now + LOGIN_SECONDS
    response = JSONResponse({"ok": True})
    response.set_cookie(COOKIE, token, max_age=LOGIN_SECONDS, httponly=True, samesite="strict",
                        secure=config["scheme"] == "https")
    return response


async def logout(request):
    logins.pop(digest(request.cookies.get(COOKIE)), None)
    for ws in list(sockets):
        with contextlib.suppress(RuntimeError):
            await ws.close()
    response = JSONResponse({"ok": True})
    response.delete_cookie(COOKIE)
    return response


async def list_sessions(request):
    code, out, _ = await tmux("list-sessions", "-F", "#{session_id}\t#{session_created}\t#{session_name}")
    rows = [line.split("\t", 2) for line in out.splitlines()] if code == 0 else []
    return JSONResponse([{"id": r[0], "created": int(r[1]), "name": r[2]} for r in rows])


async def change_session(request):
    body = await read_json(request) or {}
    action, sid, name = body.get("action"), str(body.get("id", "")), str(body.get("name", "")).strip()
    if action in ("new", "rename") and not NAME_OK.match(name):
        return JSONResponse({"error": "Names can't be empty or contain : or ."}, 400)
    if action != "new" and not re.fullmatch(r"\$\d+", sid):
        return JSONResponse({"error": "Bad session"}, 400)
    if action == "new":
        code, out, err = await tmux("new-session", "-d", "-P", "-F", "#{session_id}", "-s", name, "-c", str(Path.home()))
    elif action == "rename":
        code, out, err = await tmux("rename-session", "-t", sid, "--", name)
    elif action == "kill":
        code, out, err = await tmux("kill-session", "-t", sid)
    else:
        return JSONResponse({"error": "Bad action"}, 400)
    if code:
        return JSONResponse({"error": err or "tmux failed"}, 400)
    result = {"ok": True, "id": out.strip()}
    if action == "rename" and sid in await claude_states():
        result["claude"] = await claude.rename(tmux, sid, name)
    return JSONResponse(result)


def image_type(head):
    if head.startswith(b"\x89PNG\r\n\x1a\n"):
        return "png"
    if head.startswith(b"\xff\xd8\xff"):
        return "jpg"
    if head[:6] in (b"GIF87a", b"GIF89a"):
        return "gif"
    if head[:4] == b"RIFF" and head[8:12] == b"WEBP":
        return "webp"
    return None


async def upload(request):
    """Save one picture and return its path. The name and type sent by the browser are ignored."""
    data = bytearray()
    async for chunk in request.stream():
        data += chunk
        if len(data) > IMAGE_MAX:
            return JSONResponse({"error": "The image is larger than 20 MB"}, 413)
    kind = image_type(bytes(data[:16]))
    if not kind:
        return JSONResponse({"error": "Only PNG, JPEG, GIF and WebP images are supported"}, 415)
    folder = settings.IMAGES
    folder.mkdir(mode=0o700, parents=True, exist_ok=True)
    for old in folder.glob("image-*.*"):
        if old.stat().st_mtime < time.time() - IMAGE_DAYS * 86400:
            old.unlink(missing_ok=True)
    path = folder / f"image-{time.strftime('%Y%m%d-%H%M%S')}-{secrets.token_hex(3)}.{kind}"
    with open(os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "wb") as f:
        f.write(data)
    return JSONResponse({"path": str(path)})


async def has_voice(request):
    return JSONResponse({"on": bool(voice.key())})


async def write_voice(request):
    """A recording comes in, its text goes out. Nothing is kept."""
    data = bytearray()
    async for chunk in request.stream():
        data += chunk
        if len(data) > voice.AUDIO_MAX:
            return JSONResponse({"error": "The recording is too long"}, 413)
    if data[:4] != b"RIFF" or data[8:12] != b"WAVE":
        return JSONResponse({"error": "Only WAV recordings are supported"}, 415)
    try:
        return JSONResponse({"text": await asyncio.to_thread(voice.write_down, bytes(data))})
    except voice.VoiceError as e:
        return JSONResponse({"error": str(e), "key": isinstance(e, voice.KeyProblem)}, 502)


async def voice_key(request):
    new = (await read_json(request) or {}).get("key")
    if not isinstance(new, str):
        return JSONResponse({"error": "Bad request"}, 400)
    try:
        await asyncio.to_thread(voice.save_key, new.strip())
    except voice.VoiceError as e:
        return JSONResponse({"error": str(e)}, 400)
    return JSONResponse({"ok": True})


async def correct_text(request):
    text = (await read_json(request) or {}).get("text")
    if not isinstance(text, str) or not text.strip() or len(text) > correct.TEXT_MAX:
        return JSONResponse({"error": "The message is too long to correct" if isinstance(text, str) and text.strip() else "Bad request"}, 400)
    try:
        return JSONResponse({"text": await asyncio.to_thread(correct.correct, text)})
    except voice.VoiceError as e:
        return JSONResponse({"error": str(e), "key": isinstance(e, voice.KeyProblem)}, 502)


async def live_voice(ws):
    """The sound comes in pieces while somebody speaks, then "end". The words go back at once."""
    await ws.accept()

    async def sound():
        size = 0
        while True:
            message = await ws.receive()
            if message["type"] == "websocket.disconnect":
                raise WebSocketDisconnect
            size += len(message.get("bytes") or b"")
            if message.get("text") == "end" or size > voice.AUDIO_MAX:
                return
            if message.get("bytes"):
                yield message["bytes"]

    async def tell(text):
        await ws.send_text(json.dumps({"t": "words", "text": text}))
    with contextlib.suppress(WebSocketDisconnect, RuntimeError):
        try:
            answer = {"t": "done", "text": await voice.live(sound(), tell)}
        except voice.VoiceError as e:
            answer = {"t": "error", "error": str(e)}
        await ws.send_text(json.dumps(answer))
        await ws.close()


async def get_notes(request):
    return JSONResponse(await asyncio.to_thread(notes.read, settings.NOTES))


async def save_notes(request):
    body = await read_json(request, 2 * notes.NOTES_MAX) or {}
    text, base = body.get("text"), body.get("base")
    if not isinstance(text, str) or not isinstance(base, str):
        return JSONResponse({"error": "Bad request"}, 400)
    if len(text.encode(errors="replace")) > notes.NOTES_MAX:
        return JSONResponse({"error": "The notes are larger than 1 MB"}, 413)
    async with notes_lock:
        version = await asyncio.to_thread(notes.save, settings.NOTES, text, base)
        if version is None:        # changed by another page in the meantime
            return JSONResponse(await asyncio.to_thread(notes.read, settings.NOTES), 409)
    news = json.dumps({"t": "notes", "version": version})
    await asyncio.gather(*[asyncio.wait_for(ws.send_text(news), 5) for ws in list(sockets)], return_exceptions=True)
    return JSONResponse({"version": version})


async def claude_states():
    """{session id: busy | ask | idle} for sessions whose active pane runs Claude Code."""
    code, out, _ = await tmux("list-sessions", "-F", "#{session_id} #{pane_current_command}")
    ids = [line.split()[0] for line in out.splitlines() if claude.NAME.search(line)] if code == 0 else []
    if not ids:
        return {}
    mark, args = "webterm-" + secrets.token_hex(8), []
    for sid in ids:
        args += ["capture-pane", "-p", "-t", sid + ":", ";", "display-message", "-p", mark, ";"]
    _, out, _ = await tmux(*args[:-1])
    return {sid: claude.state(screen) or states.get(sid, "idle") for sid, screen in zip(ids, out.split(mark))}


async def watch_claude():
    """Tell the browsers when Claude starts, finishes or asks. A state counts once it is seen twice."""
    last = {}
    while True:
        await asyncio.sleep(1.5)
        if not sockets:
            continue
        try:
            now = await claude_states()
        except OSError:
            continue
        stable = {sid: s if last.get(sid) == s else states.get(sid, s) for sid, s in now.items()}
        last = now
        if stable == states:
            continue
        states.clear()
        states.update(stable)
        text = json.dumps({"t": "states", "states": stable})
        await asyncio.gather(*[asyncio.wait_for(ws.send_text(text), 5) for ws in list(sockets)], return_exceptions=True)


async def watch_usage():
    """Tell the browsers how much of the Claude plan is used, while Claude Code runs in a session."""
    asked, was_busy = float("-inf"), False
    while True:
        await asyncio.sleep(2)
        busy = "busy" in states.values()
        was_busy = was_busy or busy
        # Also soon after an answer: that is when the numbers change.
        wait = 30 if was_busy and not busy else USAGE_SECONDS
        if not sockets or not states or time.monotonic() - asked < wait:
            continue
        asked, was_busy = time.monotonic(), busy
        try:
            now = await claude.usage()
        except OSError:
            continue
        if not now or now == usage:      # a failed question keeps the last numbers
            continue
        usage.clear()
        usage.update(now)
        text = json.dumps({"t": "usage", "usage": usage})
        await asyncio.gather(*[asyncio.wait_for(ws.send_text(text), 5) for ws in list(sockets)], return_exceptions=True)


async def save_sessions():
    while True:
        await asyncio.sleep(60)
        try:
            await asyncio.to_thread(saved_sessions.save, TMUX, settings.SESSIONS)
        except Exception as e:      # never let one bad save end the loop
            print("Saving the sessions failed:", repr(e), flush=True)


def set_size(fd, cols, rows):
    cols, rows = max(20, min(500, int(cols))), max(5, min(300, int(rows)))
    fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, 0, 0))


async def scroll(sid, lines, col, row):
    """Mouse wheel. lines > 0 goes back. Same rules as a real terminal:
    programs that read the mouse (Claude Code) get wheel events, other
    full-screen programs get arrow keys, everything else scrolls tmux history."""
    lines = max(-200, min(200, int(lines)))
    _, out, _ = await tmux("display-message", "-p", "-t", sid,
                           "#{pane_in_mode} #{alternate_on} #{mouse_any_flag} #{mouse_sgr_flag} "
                           "#{pane_left} #{pane_top} #{pane_width} #{pane_height}")
    if len(out.split()) != 8:
        return
    in_mode, alternate, mouse, sgr, left, top, width, height = out.split()
    if in_mode == "0":
        if mouse == "1":
            x = max(1, min(int(width), int(col) - int(left) + 1))
            y = max(1, min(int(height), int(row) - int(top) + 1))
            button = 64 if lines > 0 else 65
            if sgr == "1":
                await tmux("send-keys", "-t", sid, "-l", f"\x1b[<{button};{x};{y}M" * abs(lines))
            else:
                event = b"\x1b[M" + bytes([32 + button, 32 + min(x, 223), 32 + min(y, 223)])
                await tmux("send-keys", "-t", sid, "-H", *[f"{b:02x}" for b in event * abs(lines)])
            return
        if alternate == "1":   # full-screen program (less, vim): send arrow keys
            await tmux("send-keys", "-t", sid, "-N", str(abs(lines)), "Up" if lines > 0 else "Down")
            return
        if lines <= 0:
            return
        await tmux("copy-mode", "-e", "-t", sid)
    if lines:
        await tmux("send-keys", "-t", sid, "-X", "-N", str(abs(lines)), "scroll-up" if lines > 0 else "scroll-down")


async def click(sid, col, row):
    """A single left click, for programs that read the mouse."""
    _, out, _ = await tmux("display-message", "-p", "-t", sid,
                           "#{pane_in_mode} #{mouse_any_flag} #{mouse_sgr_flag} "
                           "#{pane_left} #{pane_top} #{pane_width} #{pane_height}")
    if len(out.split()) != 7:
        return
    in_mode, mouse, sgr, left, top, width, height = map(int, out.split())
    x, y = int(col) - left + 1, int(row) - top + 1
    if in_mode or not mouse or not sgr or not (1 <= x <= width and 1 <= y <= height):
        return
    await tmux("send-keys", "-t", sid, "-l", f"\x1b[<0;{x};{y}M\x1b[<0;{x};{y}m")


async def mouse(sid, events):
    """Mouse events for Claude Code's message box: [button, column, row, 1 when let go]."""
    _, out, _ = await tmux("display-message", "-p", "-t", sid,
                           "#{pane_in_mode} #{mouse_any_flag} #{mouse_sgr_flag} "
                           "#{pane_left} #{pane_top} #{pane_width} #{pane_height}")
    if len(out.split()) != 7:
        return
    in_mode, reads, sgr, left, top, width, height = map(int, out.split())
    if in_mode or not reads or not sgr:
        return
    keys = ""
    for button, col, row, *up in events[:50]:
        x, y = max(1, min(width, int(col) - left + 1)), max(1, min(height, int(row) - top + 1))
        keys += f"\x1b[<{int(button)};{x};{y}{'m' if up and up[0] else 'M'}"
    await tmux("send-keys", "-t", sid, "-l", keys)


async def newest_buffer():
    return (await tmux("list-buffers", "-F", "#{buffer_name}"))[1].partition("\n")[0]


async def copied(before):
    """What Claude Code copied just now. It puts it in a new tmux buffer. Empty when nothing comes."""
    for _ in range(16):
        await asyncio.sleep(.05)
        name = await newest_buffer()
        if name and name != before:
            return (await tmux("show-buffer", "-b", name))[1]
    return ""


async def terminal(ws):
    sid = ws.query_params.get("id", "")
    if not re.fullmatch(r"\$\d+", sid):
        return await ws.close()
    try:
        cols, rows = int(ws.query_params["cols"]), int(ws.query_params["rows"])
    except (KeyError, ValueError):
        cols, rows = 80, 24
    await ws.accept()
    target = sid + ":"
    env = {k: v for k, v in os.environ.items() if k not in ("TMUX", "TMUX_PANE")}
    env.update(TERM="xterm-256color", COLORTERM="truecolor", LANG="en_US.UTF-8" if settings.MAC else "C.UTF-8")
    argv = [*TMUX, "attach-session", "-t", sid]
    pid, fd = pty.fork()
    if pid == 0:
        try:
            os.execvpe(argv[0], argv, env)
        finally:
            os._exit(127)
    set_size(fd, cols, rows)
    os.set_blocking(fd, False)
    loop = asyncio.get_running_loop()
    queue, pending = asyncio.Queue(), bytearray()

    def readable():
        try:
            data = os.read(fd, 65536)
        except BlockingIOError:
            return
        except OSError:
            data = b""
        queue.put_nowait(data)
        if not data or queue.qsize() > 64:   # end, or a slow browser: stop reading
            loop.remove_reader(fd)

    def writable():
        try:
            del pending[:os.write(fd, pending)]
        except BlockingIOError:
            return
        except OSError:
            pending.clear()
        if not pending:
            loop.remove_writer(fd)

    async def pump():
        with contextlib.suppress(WebSocketDisconnect, RuntimeError):
            while data := await queue.get():
                await ws.send_bytes(data)
                if queue.qsize() == 32:
                    loop.add_reader(fd, readable)
            await ws.close(4000, "detached")

    jobs = set()

    async def tell_copied(before):
        with contextlib.suppress(WebSocketDisconnect, RuntimeError, OSError):
            await ws.send_text(json.dumps({"t": "copied", "text": await copied(before)}))

    finder = search.Search(tmux, target)

    async def tell(m):
        await ws.send_text(json.dumps(m))

    async def handle(m):
        if m["t"] == "size":
            set_size(fd, m["cols"], m["rows"])
        elif m["t"] == "scroll":
            await scroll(target, m["lines"], m.get("col", 0), m.get("row", 0))
        elif m["t"] == "click":
            await click(target, m["col"], m["row"])
        elif m["t"] == "mouse":
            before = await newest_buffer() if m.get("copy") else ""
            await mouse(target, m["events"])
            if m.get("copy"):
                job = asyncio.create_task(tell_copied(before))
                jobs.add(job)
                job.add_done_callback(jobs.discard)
        elif m["t"] == "clear":
            await claude.clear(tmux, target)
        elif m["t"] == "find":
            finder.ask(m, tell)

    task = None
    try:
        await ws.send_text(json.dumps({"t": "tmux", "version": await tmux_version()}))
        await ws.send_text(json.dumps({"t": "states", "states": states}))
        await ws.send_text(json.dumps({"t": "usage", "usage": usage}))
        sockets.add(ws)
        loop.add_reader(fd, readable)
        task = asyncio.create_task(pump())
        while (message := await ws.receive())["type"] != "websocket.disconnect":
            if message.get("bytes"):
                pending += message["bytes"]
                loop.add_writer(fd, writable)
            elif message.get("text"):
                with contextlib.suppress(ValueError, KeyError, TypeError):
                    await handle(json.loads(message["text"]))
    except (WebSocketDisconnect, RuntimeError):
        pass
    finally:
        sockets.discard(ws)
        if finder.kind or finder.job and not finder.job.done():      # do not leave the session in the search
            job = finder.ask({"close": True}, tell)
            closing.add(job)
            job.add_done_callback(closing.discard)
        if task:
            task.cancel()
        loop.remove_reader(fd)
        loop.remove_writer(fd)
        os.close(fd)                       # hangs up this client only
        with contextlib.suppress(ProcessLookupError):
            os.kill(pid, signal.SIGHUP)
        threading.Thread(target=os.waitpid, args=(pid, 0), daemon=True).start()


def make_app(config):
    @contextlib.asynccontextmanager
    async def lifespan(app):
        tasks = [asyncio.create_task(watch_claude()), asyncio.create_task(watch_usage()), asyncio.create_task(save_sessions())]
        yield
        for task in tasks:
            task.cancel()

    app = Starlette(lifespan=lifespan, routes=[
        Route("/", index),
        Route("/api/login", login, methods=["POST"]),
        Route("/api/logout", logout, methods=["POST"]),
        Route("/api/sessions", list_sessions, methods=["GET"]),
        Route("/api/sessions", change_session, methods=["POST"]),
        Route("/api/upload", upload, methods=["POST"]),
        Route("/api/voice", has_voice, methods=["GET"]),
        Route("/api/voice", write_voice, methods=["POST"]),
        Route("/api/voice/key", voice_key, methods=["POST"]),
        Route("/api/correct", correct_text, methods=["POST"]),
        Route("/api/notes", get_notes, methods=["GET"]),
        Route("/api/notes", save_notes, methods=["POST"]),
        WebSocketRoute("/ws", terminal),
        WebSocketRoute("/ws/voice", live_voice),
        Mount("/static", StaticFiles(directory=STATIC)),
    ])
    app.state.config = config
    app.add_middleware(Guard, config=config)
    return app
