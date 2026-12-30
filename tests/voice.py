"""Voice typing in a real browser with an imitated microphone and Gemini. Run: python tests/voice.py [firefox] [folder for screenshots]
Firefox needs a sound card, also an imitated one: pulseaudio -D -n -L module-null-sink -L module-native-protocol-unix"""
import json, sys, tempfile
from pathlib import Path

from playwright.sync_api import sync_playwright

from test_server import PASSWORD, App

args = sys.argv[1:]
engine = args.pop(0) if args and args[0] in ("chromium", "firefox") else "chromium"
shots, failed = Path(args[0]) if args else None, 0
SAID = "سرویس Docker رو ری‌استارت کن"


def check(name, ok, info=""):
    global failed
    failed += not ok
    print("PASS" if ok else "FAIL", name, "" if ok else info, flush=True)


with sync_playwright() as p, tempfile.TemporaryDirectory() as folder:
    app = App(Path(folder))
    app.cli("voice", input="k1\n")
    app.cli("password", input=PASSWORD + "\n")
    app.start()
    app.tmux("new-session", "-d", "-s", "one", "-x", "90", "-y", "25")
    app.tmux("new-session", "-d", "-s", "two", "-x", "90", "-y", "25")
    options = ({"args": ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"]} if engine == "chromium" else
               {"firefox_user_prefs": {"media.navigator.streams.fake": True, "media.navigator.permission.disabled": True}})
    browser = getattr(p, engine).launch(**options)
    try:
        page, errors, sent, answer, live = browser.new_page(viewport={"width": 1100, "height": 600}), [], [], {"json": {"text": SAID}}, {"works": True, "sound": b"", "ended": 0}
        page.on("pageerror", lambda e: errors.append(str(e)))

        def gemini(route):
            if route.request.method == "GET":
                return route.continue_()
            sent.append(route.request.post_data_buffer)
            page.wait_for_timeout(300)
            route.fulfill(**answer)
        page.route("**/api/voice", gemini)

        def speech(ws):
            live["sound"] = b""

            def got(message):
                if isinstance(message, bytes):
                    live["sound"] += message
                    if not live["works"]: return ws.close()
                    ws.send(json.dumps({"t": "words", "text": "سرویس داکر"}))
                elif message == "end":
                    live["ended"] += 1
                    ws.send(json.dumps({"t": "done", "text": SAID}))
            ws.on_message(got)
        page.route_web_socket("**/ws/voice", speech)
        page.goto(app.origin); page.fill("#password", PASSWORD); page.click("#login button"); page.wait_for_selector("#menu .row")
        page.evaluate("async () => { await refresh(); for (const n of ['two', 'one']) openSession(sessions.find(s => s.name === n).id); $('menu').hidePopover(); }")
        page.wait_for_timeout(600)
        screen = lambda name: app.tmux("capture-pane", "-p", "-t", f"={name}:").strip()
        check("the button is there", page.is_visible("#mic"))

        def until(js):
            for _ in range(100):
                if page.evaluate(js): return
                page.wait_for_timeout(50)
            raise TimeoutError(js)

        def speak(seconds=1.8):
            page.click("#mic"); until("voice?.state === 'on'"); page.wait_for_timeout(seconds * 1000)
        speak()
        got = page.get_attribute("#mic", "aria-pressed"), page.inner_text("#mic .time")
        check("it shows that it records", got == ("true", "0:01"), got)
        box = page.evaluate("(() => { const b = $('said').getBoundingClientRect(), c = document.querySelector('.screen:not(.hide) .cursor').getBoundingClientRect(); return [$('said').innerText.trim(), $('said').firstElementChild.dir, b.top >= c.bottom || b.bottom <= c.top]; })()")
        check("the words are there while speaking, not over the cursor", box == ["سرویس داکر", "rtl", True], box)
        if shots: page.screenshot(path=shots / f"voice-{engine}.png")
        page.evaluate("select(tabs.find(t => t.name === 'two'))")
        page.click("#mic"); until("!voice"); page.wait_for_timeout(500)
        seconds = len(live["sound"]) / 32000
        check("the sound goes out live, all of it", 1.2 < seconds < 4 and any(live["sound"]) and live["ended"] == 1 and not sent, (seconds, live["ended"]))
        check("the box is gone", page.locator("#said").is_hidden())
        check("the text goes to the tab where it started, without Enter", SAID in screen("one") and len(screen("one").splitlines()) == 1 and SAID not in screen("two"), [screen("one"), screen("two")])
        speak(.3); page.keyboard.press("Escape"); page.wait_for_timeout(700)
        check("Esc throws it away", live["ended"] == 1 and not sent and page.evaluate("voice === null") and page.get_attribute("#mic", "aria-pressed") == "false")
        page.click("#note"); page.wait_for_timeout(300); page.click("#note-text"); page.keyboard.type("a ")
        speak(.3); page.click("#mic"); until("!voice"); page.wait_for_timeout(200)
        check("it types into the notes", page.inner_text("#note-text").strip() == "a " + SAID, page.inner_text("#note-text"))
        page.click("#note")
        page.evaluate("active.term.input('\\x03')"); before = live["ended"]
        speak(0); page.wait_for_timeout(3000); still = page.evaluate("voice?.state")
        for _ in range(90):
            if page.evaluate("!voice"): break
            page.wait_for_timeout(50)
        page.wait_for_timeout(300)
        check("it ends by itself when no more words come", (engine == "firefox" or still == "on") and live["ended"] == before + 1 and page.evaluate("voice === null") and SAID in screen("two"), (still, live["ended"], screen("two")))
        page.evaluate("active.term.input('\\x03')"); before = live["ended"]
        page.hover("#mic"); page.mouse.down(); first = page.inner_text("#said")
        until("voice?.state === 'on'"); first = [first.split("…")[0], page.inner_text("#said")]
        page.evaluate("voice.ear.done = () => true"); page.wait_for_timeout(700)
        held = page.evaluate("voice?.state")
        page.mouse.move(400, 300); page.mouse.up(); until("!voice"); page.wait_for_timeout(300)
        check("it answers at once", first[0] in ("Starting the microphone", "Listening") and first[1] != "", first)
        check("holding it: a pause does not end it, letting go does", held == "on" and live["ended"] == before + 1 and SAID in screen("two"), (held, live["ended"] - before))
        page.focus("#mic"); page.keyboard.press("Enter"); until("voice?.state === 'on'"); page.keyboard.press("Escape")
        check("the keyboard starts it too", page.evaluate("voice === null"))
        live["works"] = False
        page.evaluate("active.term.input('\\x03')")
        speak(.8); page.click("#mic"); until("!voice"); page.wait_for_timeout(400)
        wav = sent[0]
        check("without the live way the whole recording is sent", wav[:4] == b"RIFF" and .4 < (len(wav) - 44) / 32000 < 3 and any(wav[44:]) and SAID in screen("two"), [len(wav), screen("two")])
        answer.clear(); answer.update(status=502, json={"error": "Gemini: busy"})
        speak(.3); page.click("#mic"); until("!voice")
        check("an error is told and it is ready again", page.inner_text("#toast") == "Gemini: busy" and page.is_visible("#mic"), page.inner_text("#toast"))
        page.evaluate("() => { navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException('', 'NotAllowedError')); }")
        page.click("#mic"); page.wait_for_timeout(200)
        check("without permission it says so", "Allow this page" in page.inner_text("#toast") and page.evaluate("voice === null"))
        app.cli("voice", input="\n"); page.reload(); page.wait_for_selector("#tabs .tab"); page.wait_for_timeout(400)
        page.click("#mic"); page.wait_for_timeout(200)
        got = [page.is_visible("#voice-key"), page.evaluate("document.activeElement.id")]
        if shots: page.screenshot(path=shots / f"voice-key-{engine}.png")
        page.keyboard.type("bad"); page.keyboard.press("Enter"); page.wait_for_timeout(500)
        got += [page.inner_text("#voice-error")]
        page.route("**/api/voice/key", lambda route: route.fulfill(json={"ok": True}))
        page.fill("#voice-secret", "good"); page.click("#voice-save"); page.wait_for_timeout(300)
        got += [page.is_visible("#voice-key"), page.evaluate("voiceOn && $('voice-secret').value === ''")]
        check("without a key it asks for one", got == [True, "voice-secret", "That does not look like a key", False, True], got)
        app.cli("voice", input="k1\n")
        if engine == "chromium":
            phone = browser.new_context(viewport={"width": 412, "height": 700}, has_touch=True, is_mobile=True, storage_state=page.context.storage_state()).new_page()
            phone.goto(app.origin); phone.wait_for_timeout(1000)
            key = phone.locator("#keys [data-voice]")
            check("a phone has it in the row of keys", key.is_visible() and phone.locator("#mic").is_hidden())
            box = key.bounding_box(); x, y = box["x"] + 20, box["y"] + 20
            finger = phone.context.new_cdp_session(phone)
            touch = lambda kind: finger.send("Input.dispatchTouchEvent", {"type": kind, "touchPoints": [] if kind == "touchEnd" else [{"x": x, "y": y}]})
            state = lambda: phone.evaluate("voice?.state")
            touch("touchStart"); touch("touchEnd"); phone.wait_for_timeout(700); got = [state()]
            touch("touchStart"); touch("touchEnd"); phone.wait_for_timeout(50); got += [state() != "on"]
            phone.evaluate("dropVoice()")
            touch("touchStart"); phone.wait_for_timeout(1000); got += [state()]
            touch("touchEnd"); phone.wait_for_timeout(50); got += [state() != "on"]
            phone.evaluate("dropVoice()")
            check("a finger taps and holds it", got == ["on", True, "on", True], got)
            if shots: phone.screenshot(path=shots / "voice-phone.png")
        check("no page errors", not errors, errors)
    finally:
        browser.close(); app.stop(); app.tmux("kill-server")
sys.exit(failed)
