"""The check of Persian in the message box. Run: python tests/check.py [chromium|firefox|webkit] [folder for screenshots]"""
import io, sys, tempfile
from pathlib import Path

from PIL import Image
from playwright.sync_api import sync_playwright

from test_server import PASSWORD, App

args = sys.argv[1:]
engine = args.pop(0) if args and args[0] in ("chromium", "firefox", "webkit") else "chromium"
shots, failed = Path(args[0]) if args else None, 0
BAD, GOOD = "من می خواهم کتاب ها را با main.py ببینم ،بعد", "من می‌خواهم کتاب‌ها را با main.py ببینم، بعد"


def check(name, ok, info=""):
    global failed
    failed += not ok
    print("PASS" if ok else "FAIL", name, "" if ok else info, flush=True)


with sync_playwright() as p, tempfile.TemporaryDirectory() as folder:
    app = App(Path(folder))
    app.cli("password", input=PASSWORD + "\n")
    app.start()
    fake = Path(__file__).with_name("fake_claude.py")
    app.tmux("-f", "/dev/null", "new-session", "-d", "-s", "box", "-x", "100", "-y", "20", f"exec bash -c \"exec -a claude {sys.executable} {fake}\"")
    browser = getattr(p, engine).launch()
    try:
        page, errors, loaded = browser.new_page(viewport={"width": 900, "height": 400}), [], []
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.on("request", lambda r: loaded.append(r.url.split("/")[-1]))

        def ready():
            for _ in range(40):
                page.wait_for_timeout(200)
                if page.evaluate("!!active?.field()"): return
        page.goto(app.origin); page.fill("#password", PASSWORD); page.click("#login button"); page.click("#menu .row >> text=box")
        ready()

        def write(text):
            page.keyboard.press("Control+c"); page.wait_for_timeout(200)
            page.evaluate("t => active.sendBytes(new TextEncoder().encode(t))", text); page.wait_for_timeout(700)

        def colors():
            """How many points of the row have a color: a red, blue or purple ground."""
            b = page.evaluate("(() => { const q = active.rows[active.field().top].getBoundingClientRect(); return { x: q.x, y: q.y, width: q.width - 1, height: q.height }; })()")
            image = Image.open(io.BytesIO(page.screenshot(clip=b))).convert("RGB")
            return sum(max(c) - min(c) > 35 for c in image.getdata())

        places = """() => { const y = active.field().top, r = document.createRange(), box = active.rows[y].querySelector('b.rtl');
          return { width: box.firstChild.getBoundingClientRect().width, room: box.clientWidth, text: active.rows[y].textContent.replace(/[\\u200e\\u200f]/g, ''),
            at: active.rows[y].map.filter(m => m.node.parentElement.closest('b.rtl')).map(m => { r.setStart(m.node, m.at); r.setEnd(m.node, m.at + m.len); const q = r.getBoundingClientRect(); return [m.node.data.substr(m.at, m.len), q.left, q.right]; }) }; }"""
        write(BAD)
        before, off = page.evaluate(places), colors()
        check("it is off at first and loads nothing", off == 0 and "dorost-highlight.woff2" not in loaded, (off, loaded))
        page.click("#look"); page.click("#check"); page.wait_for_timeout(900); page.keyboard.press("Escape"); page.wait_for_timeout(200)
        on, after = colors(), page.evaluate(places)
        if shots: page.screenshot(path=shots / f"check-{engine}.png")
        check("mistakes have a color", on > 800, on)
        check("the text is the same and fits", after["text"] == before["text"] and after["width"] <= after["room"] + 1, (before["width"], after["width"], after["room"]))
        spaces = [b - a for c, a, b in after["at"] if c == " "]
        cell = page.evaluate("cell.w")
        check("spaces have the width of a column", engine == "webkit" or all(abs(s - cell) < .6 for s in spaces), (cell, spaces))
        persian = [a for c, a, b in after["at"] if "\u0600" <= c <= "\u06ff"]
        check("each letter has its own place for the cursor", all(x > y for x, y in zip(persian, persian[1:])), persian)
        page.mouse.click(*page.evaluate("(() => { const m = active.rows[active.field().top].map.find(m => m.x === 12), r = document.createRange(); r.setStart(m.node, m.at); r.setEnd(m.node, m.at + 1); const q = r.getBoundingClientRect(); return [(q.left + q.right) / 2, (q.top + q.bottom) / 2]; })()"))
        page.wait_for_timeout(500)
        check("a click puts the cursor at that letter", page.evaluate("active.term.buffer.active.cursorX") == 12, page.evaluate("active.term.buffer.active.cursorX"))
        write("من  می خواهم  ")
        got = page.evaluate(places)["at"]
        check("double and last blanks stay", len(got) == 14 and all(b - a > 2 for c, a, b in got if c == " ") and abs(page.evaluate("active.cursor.getBoundingClientRect().left") - got[-1][1]) < 3, (got, page.evaluate("active.cursor.getBoundingClientRect().left")))
        write(GOOD)
        if shots: page.screenshot(path=shots / f"good-{engine}.png")
        check("right text has no color", colors() == 0, colors())
        check("only the message box has this font", page.evaluate("active.rows.every((r, y) => y === active.field().top || !r.querySelector('.check'))"))
        cost = page.evaluate("(() => { const t = performance.now(); for (let i = 0; i < 20; i++) { active.keys = []; active.draw(); active.grid.offsetHeight; } return (performance.now() - t) / 20; })()")
        check(f"drawing stays fast ({cost:.1f} ms)", cost < 40, cost)
        page.reload(); ready(); page.wait_for_timeout(900); write(BAD)
        check("it stays on after a reload", colors() > 800, colors())
        page.click("#look"); page.click("#check"); page.keyboard.press("Escape"); page.wait_for_timeout(300)
        check("it can be turned off", colors() == 0, colors())
        check("no page errors", not errors, errors)
    finally:
        browser.close(); app.stop(); app.tmux("kill-server")
sys.exit(failed)
