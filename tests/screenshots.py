"""Draws the pictures of the README with sample text: python3 tests/screenshots.py docs"""
import sys, tempfile
from pathlib import Path
from playwright.sync_api import sync_playwright
from test_server import PASSWORD, App

OUT = Path(sys.argv[1])
GREEN, DIM, OFF = "\x1b[32m", "\x1b[2m", "\x1b[0m"
TABLE = f"""  ┌──────────────┬─────────┬────────────────────┐
  │ سرویس        │ status  │ توضیح              │
  ├──────────────┼─────────┼────────────────────┤
  │ سرور اصلی    │ {GREEN}running{OFF} │ همه چیز درست است   │
  │ پشتیبان      │ \x1b[31mstopped{OFF} │ دیشب خاموش شد      │
  └──────────────┴─────────┴────────────────────┘"""
WIDE = f"""❯ سلام! تست‌ها رو اجرا کن و بگو وضعیت سرویس‌ها چطوره

{GREEN}●{OFF} همهٔ تست‌ها قبول شدن. فقط فایل config.py عوض شده و سوییچ --output هم اضافه شد.
  حالا می‌تونی خروجی رو با -o توی مسیر ~/reports/ ذخیره کنی:

{TABLE}

{GREEN}●{OFF} English lines stay on the left, and links work: \x1b[34mhttps://github.com/MortyTech/WebTerm{OFF}
"""
SMALL = f"""❯ سلام! تست‌ها رو اجرا کن

{GREEN}●{OFF} همهٔ تست‌ها قبول شدن.
  سوییچ --output هم اضافه شد.

  ┌──────────┬─────────┬────────────┐
  │ سرویس    │ status  │ توضیح      │
  ├──────────┼─────────┼────────────┤
  │ سرور     │ {GREEN}running{OFF} │ همه خوب    │
  │ پشتیبان  │ \x1b[31mstopped{OFF} │ خاموش شد   │
  └──────────┴─────────┴────────────┘

{GREEN}●{OFF} English stays on the left.
"""
NOTES = """کارهای این هفته

- سوییچ --output رو به README اضافه کنم
- نسخهٔ جدید رو روی سرور تست کنم، بعد /restart بزنم
- جواب ایمیل علی درباره‌ی گزارش ماهانه

Deploy steps
1. run the tests
2. git push
3. check https://example.com/status

ایده: یه تم روشن‌تر برای کار توی روز"""

with tempfile.TemporaryDirectory() as folder, sync_playwright() as p:
    app = App(Path(folder) / "home")
    app.cli("password", input=PASSWORD + "\n")
    app.start()
    app.tmux("-f", "/dev/null", "new-session", "-d", "-s", "webterm", "sh")
    app.tmux("set", "-g", "status", "off")
    for name in ("پروژه", "api"):
        app.tmux("new-session", "-d", "-s", name, "sh")
    browser = p.chromium.launch()

    def fill(text, size):
        columns, lines = size["cols"], text.count("\n")
        rule, draft = DIM + "─" * columns + OFF, "❯ حالا یه گزارش کوتاه هم بنویس"
        (Path(folder) / "screen").write_text(f"\x1b[H\x1b[2J{text}\n{rule}\n{draft}\n{rule}\n{DIM}  ? for shortcuts{OFF}\x1b[{lines + 3};{len(draft) + 1}H")
        app.tmux("respawn-pane", "-k", "-t", "=پروژه:", f"stty -echo; cat '{folder}/screen'; sleep 600")

    def picture(page, name):
        page.evaluate("""() => { const of = name => tabs.find(t => t.name === name);
          for (const t of tabs) t.state = t.name === 'webterm' ? 'busy' : 'idle';
          if (of('api')) of('api').alert = 'done';
          const now = Date.now() / 1000; usage = { session: { used: 34, resets: now + 8000 }, week: { used: 58, resets: now + 300000 } };
          document.querySelector('#toast').hidden = true; drawTabs(); drawUsage(); }""")
        page.add_style_tag(content=".tab .dot.busy { animation: none !important; -webkit-mask-position: -64px 0 !important; mask-position: -64px 0 !important }")
        page.wait_for_timeout(150)
        page.screenshot(path=str(OUT / name))

    def start(names, text, **options):
        page = browser.new_context(device_scale_factor=2, **options).new_page()
        page.on("pageerror", lambda e: sys.exit(str(e)))
        page.goto(app.origin)
        page.fill("#password", PASSWORD)
        page.click("#login button")
        page.wait_for_timeout(400)
        for n, name in enumerate(names):
            if n: page.click("#add")
            page.click(f"#menu >> text={name}")
            page.wait_for_timeout(400)
        page.evaluate("document.querySelector('#looks').showPopover()")
        page.click("#fonts >> text=Parastoo")
        page.evaluate("document.querySelector('#looks').hidePopover()")
        page.evaluate("name => select(tabs.find(t => t.name === name))", "پروژه")
        page.wait_for_timeout(500)
        fill(text, page.evaluate("({ cols: active.term.cols, rows: active.term.rows })"))
        page.wait_for_timeout(700)
        return page

    page = start(["webterm", "پروژه", "api"], WIDE, viewport={"width": 1270, "height": 460})
    page.evaluate("pin(tabs[0])")
    picture(page, "dark.png")
    page.evaluate("""() => { voice = { state: "on", tab: active, since: performance.now() - 7000, words: "تست‌ها رو دوباره اجرا کن و اگه همه چیز درست بود commit و push کن" }; drawVoice(); }""")
    picture(page, "voice.png")
    page.evaluate("voice = null; drawVoice()")
    page.click("#look")
    picture(page, "fonts.png")
    page.keyboard.press("Escape")
    page.click("#note")
    page.wait_for_timeout(300)
    page.evaluate("text => { notes.editor.replace(text); return notes.save(); }", NOTES)
    page.wait_for_timeout(400)
    picture(page, "notes.png")
    page.click("#note")
    page.evaluate("setTheme('paper')")
    picture(page, "light.png")
    phone = start(["پروژه"], SMALL, viewport={"width": 412, "height": 640}, is_mobile=True, has_touch=True)
    picture(phone, "phone.png")
    phone.evaluate("setTheme('paper')")
    phone.wait_for_timeout(200)
    picture(phone, "phone-light.png")
    browser.close()
    app.stop()
    app.tmux("kill-server")
