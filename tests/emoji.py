"""The emoji button. Run: python tests/emoji.py [chromium|firefox|webkit] [folder for screenshots]"""
import sys, tempfile
from pathlib import Path

from playwright.sync_api import sync_playwright

from test_server import PASSWORD, App

args = sys.argv[1:]
engine = args.pop(0) if args and args[0] in ("chromium", "firefox", "webkit") else "chromium"
shots, failed = Path(args[0]) if args else None, 0


def check(name, ok, info=""):
    global failed
    failed += not ok
    print("PASS" if ok else "FAIL", name, "" if ok else info, flush=True)


with sync_playwright() as p, tempfile.TemporaryDirectory() as folder:
    app = App(Path(folder))
    app.cli("password", input=PASSWORD + "\n")
    app.start()
    app.tmux("-f", "/dev/null", "new-session", "-d", "-s", "one", "-x", "90", "-y", "25", "cat")
    browser = getattr(p, engine).launch()
    try:
        page, errors, loaded = browser.new_page(viewport={"width": 1100, "height": 600}), [], []
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.on("request", lambda r: loaded.append(r.url.split("/")[-1]))
        page.goto(app.origin); page.fill("#password", PASSWORD); page.click("#login button"); page.click("#menu .row >> text=one")
        page.wait_for_timeout(600)
        screen = lambda: app.tmux("capture-pane", "-p", "-t", "=one:").replace("\n", "")
        shown = lambda: page.locator("#emoji-list button").all_inner_texts()

        def open_it():
            page.click("#emoji"); page.wait_for_selector("#emoji-list button"); page.wait_for_timeout(100)
        check("nothing is loaded before it is used", not {"emoji.json", "noto-emoji.woff2"} & set(loaded), loaded)
        open_it()
        if shots: page.screenshot(path=shots / f"emoji-{engine}.png")
        check("all of them are there", len(shown()) > 1800)
        page.keyboard.type("موشک"); page.wait_for_timeout(100)
        check("the search knows Persian", "🚀" in shown() and len(shown()) < 20, shown()[:20])
        page.fill("#emoji-text", "rocket"); page.keyboard.press("Enter"); page.wait_for_timeout(400)
        check("Enter takes the first one", screen().startswith("🚀") and page.is_hidden("#emojis"), screen())
        page.keyboard.type("ab"); page.wait_for_timeout(300)
        check("the typing goes on in the terminal", screen().startswith("🚀ab"), screen())
        open_it()
        check("it is remembered as recent", shown()[0] == "🚀" and page.inner_text("#emoji-list h2") == "Recent")
        page.fill("#emoji-text", "red heart"); page.click("#emoji-list button >> nth=0", modifiers=["Shift"])
        page.wait_for_timeout(200); stays = page.is_visible("#emojis")
        page.keyboard.press("Escape"); page.wait_for_timeout(300)
        check("with Shift it stays open, Esc closes it", stays and page.is_hidden("#emojis") and "❤" in screen(), (stays, screen()))
        open_it(); page.keyboard.press("ArrowDown"); page.keyboard.press("ArrowRight"); page.wait_for_timeout(50)
        second = page.evaluate("document.activeElement.textContent"); page.keyboard.press("Escape")
        check("the arrows move in the list", second == "🚀", second)

        page.click("#note"); page.wait_for_timeout(300); page.click("#note-text"); page.keyboard.type("ab"); page.keyboard.press("ArrowLeft")
        open_it(); page.fill("#emoji-text", "rocket"); page.keyboard.press("Enter"); page.wait_for_timeout(200); page.keyboard.type("c")
        page.wait_for_timeout(200)
        check("in the notes it goes to the cursor", page.inner_text("#note-text").strip() == "a🚀cb", page.inner_text("#note-text"))
        page.evaluate("document.activeElement.blur(); getSelection().removeAllRanges()")
        open_it(); page.fill("#emoji-text", "rocket"); page.keyboard.press("Enter"); page.wait_for_timeout(200)
        check("without a cursor it goes to the end", page.inner_text("#note-text").strip() == "a🚀cb🚀", page.inner_text("#note-text"))
        page.click("#note")

        page.click("#look"); fonts = page.locator("#emoji-fonts button")
        if engine == "webkit":
            print("     Noto is offered:", fonts.count() == 2)
        else:
            family = "getComputedStyle(active.grid).fontFamily.includes('NotoEmoji')"
            before = page.evaluate(family)
            fonts.nth(1).click(); page.wait_for_timeout(1500)
            got = [before, page.evaluate(family), "noto-emoji.woff2" in loaded, page.evaluate("document.fonts.check('20px NotoEmoji', '🚀')")]
            if shots: page.screenshot(path=shots / f"emoji-font-{engine}.png")
            page.keyboard.press("Escape"); page.reload(); page.wait_for_timeout(1000)
            app.tmux("send-keys", "-t", "=one:", "Enter", "-l", "x🚀⚠️❤️👍✅1#x"); page.wait_for_timeout(500)
            if shots: page.screenshot(path=shots / f"emoji-noto-{engine}.png")
            check("Noto is loaded when chosen, and remembered", got == [False, True, True, True] and page.evaluate(family), got)
        check("no page errors", not errors, errors)
    finally:
        browser.close(); app.stop(); app.tmux("kill-server")
sys.exit(failed)
