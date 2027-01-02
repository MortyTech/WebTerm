"""The button that corrects the message box. Run: python tests/correct.py [chromium|firefox|webkit] [folder for screenshots]"""
import sys, tempfile
from pathlib import Path

from playwright.sync_api import sync_playwright

from test_server import PASSWORD, App

args = sys.argv[1:]
engine = args.pop(0) if args and args[0] in ("chromium", "firefox", "webkit") else "chromium"
shots, failed = Path(args[0]) if args else None, 0
OLD, NEW = "در واقه main.py رو ببین", "در واقع main.py رو ببین"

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
        page, errors, asked, answers = browser.new_page(viewport={"width": 900, "height": 400}), [], [], []
        page.on("pageerror", lambda e: errors.append(str(e)))

        def gemini(route):
            asked.append(route.request.post_data_json["text"])
            page.wait_for_timeout(50)
            answer = answers.pop(0)
            route.fulfill(status=502 if "error" in answer else 200, json=answer)
        page.route("**/api/correct", gemini)

        def ready():
            for _ in range(40):
                page.wait_for_timeout(200)
                if page.evaluate("!!active?.field()"): return
        page.goto(app.origin); page.fill("#password", PASSWORD); page.click("#login button"); page.click("#menu .row >> text=box")
        ready()

        def write(text):
            page.keyboard.press("Control+c"); page.wait_for_timeout(200)
            page.evaluate("t => active.sendBytes(new TextEncoder().encode(t))", text); page.wait_for_timeout(700)

        box = lambda: page.evaluate("active.draft()")

        def press():
            page.click("#correct")
            for _ in range(60):
                page.wait_for_timeout(100)
                if not page.evaluate("correcting"): break
            page.wait_for_timeout(500)
            return page.inner_text("#toast")
        check("an empty box is told", "empty" in press() and not asked)
        write(OLD); answers.append({"text": NEW}); told = press()
        if shots: page.screenshot(path=shots / f"correct-{engine}.png")
        check("the text is corrected", asked == [OLD] and box() == NEW and told.startswith("1 word corrected"), (asked, box(), told))
        check("pressed again, the old text is back", "back" in press() and box() == OLD and len(asked) == 1, box())
        page.keyboard.type("x"); page.wait_for_timeout(300)
        check("typing goes on after it", box() == OLD + "x", box())
        write(OLD); answers.append({"text": OLD})
        check("nothing wrong", press() == "Nothing to correct" and box() == OLD, box())
        answers.append({"error": "Gemini: no answer. Try again."})
        check("a problem leaves the text", "no answer" in press() and box() == OLD, box())
        write("[Image #1] " + OLD); told = press()
        check("a message with a picture is left alone", "picture" in told and len(asked) == 3, told)
        write(OLD); answers.append({"text": NEW})
        page.evaluate("() => { const real = fetch; window.fetch = async (...a) => { const r = await real(...a); window.fetch = real; active.sendBytes(new TextEncoder().encode('!')); await pause(500); return r; }; }")
        told = press()
        check("a message that changed meanwhile stays", "changed" in told and box() == OLD + "!", (told, box()))
        answers.append({"error": "Correcting needs a Gemini key", "key": True}); press()
        check("without a key it asks for one", page.evaluate("$('voice-key').open") and "key" in page.inner_text("#voice-error"))
        check("no page errors", not errors, errors)
    finally:
        browser.close(); app.stop(); app.tmux("kill-server")
sys.exit(failed)
