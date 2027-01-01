"""Checks the page in Chromium, as a computer and as a phone. Run: python tests/browser.py [folder for screenshots]
Needs: pip install playwright && playwright install chromium"""
import json, re, sys, tempfile
from pathlib import Path

from playwright.sync_api import sync_playwright

from test_server import PASSWORD, App

shots = Path(sys.argv[1]) if len(sys.argv) > 1 else None
failed = []


def check(name, ok, info=""):
    print("PASS" if ok else "FAIL", name, "" if ok else info, flush=True)
    if not ok:
        failed.append(name)


def text(page):
    return page.evaluate("active.rows.map(r => r.textContent.trimEnd()).join('\\n')")


def enter(page, app):
    page.goto(app.origin)
    if page.viewport_size["width"] == 1100:
        page.wait_for_timeout(400)
        check("the login page has the logo and the name", page.inner_text("#login h1").strip() == "WebTerm" and page.evaluate("document.querySelector('#login img').naturalWidth") == 192)
        shot(page, "../.work/login.png")
    page.fill("#password", PASSWORD)
    page.click("#login button")
    page.wait_for_selector("#menu .row")


def many_tabs(page, app):
    """Drags the first of six tabs to the end and back: did they scroll, the two orders, and is the drag over."""
    enter(page, app)
    page.evaluate("async () => { await refresh(); for (const s of sessions.filter(s => s.name.startsWith('many')).sort((a, b) => a.name < b.name ? -1 : 1)) openSession(s.id); }")
    page.wait_for_timeout(500)
    page.evaluate("$('tabs').scrollLeft = 0")
    order = lambda: page.evaluate("tabs.map(t => +t.name.slice(4))")
    bar = page.locator("#tabs").bounding_box()
    left, right, y = bar["x"] + 60, bar["x"] + bar["width"], bar["y"] + 18
    got = [page.evaluate("$('tabs').scrollWidth > $('tabs').clientWidth + 200")]
    for start, end in ((left, right - 8), (right - 60, bar["x"] + 8)):
        page.mouse.move(start, y); page.mouse.down(); page.mouse.move(end, y, steps=25)
        for n in range(30):
            page.mouse.move(end + n % 2, y); page.wait_for_timeout(100)
        page.mouse.up(); page.wait_for_timeout(200)
        got.append(order())
    return got + [page.evaluate("dragged === null && pull === null && $('tabs').scrollLeft === 0")]


def side_by_side(page, app):
    """Puts tabs side by side in every way. Gives (name, ok, info) for each check."""
    enter(page, app)
    page.evaluate("async () => { await refresh(); for (const s of sessions.filter(s => s.name.startsWith('many')).sort((a, b) => a.name < b.name ? -1 : 1)) openSession(s.id); select(tabs[0]); $('menu').hidePopover(); }")
    page.wait_for_timeout(500)
    def now():       # the layout in percent
        return page.evaluate("Object.fromEntries(boxes(layout).filter(([t]) => t.id).map(([t, b]) => [t.name.slice(4), [b.x, b.y, b.w, b.h].map(n => Math.round(n * 100))]))")
    area = page.locator("#screens").bounding_box()
    def pull_down(n, fx, fy, keep=False):
        b = page.locator(".tab .name").nth(n).bounding_box()
        x, y = area["x"] + area["width"] * fx, area["y"] + area["height"] * fy
        page.mouse.move(b["x"] + 50, b["y"] + 18); page.mouse.down(); page.mouse.move(b["x"] + 55, b["y"] + 24, steps=3)
        page.mouse.move(x, y, steps=8); page.mouse.move(x + 1, y); page.wait_for_timeout(150)
        aim = page.evaluate("$('aim').hidden ? null : ['left', 'top', 'width', 'height'].map(k => Math.round(parseFloat($('aim').style[k])))")
        if not keep: page.mouse.up(); page.wait_for_timeout(300)
        return aim
    active = lambda: page.evaluate("active.name.slice(4)")
    aim = pull_down(1, .95, .5)
    yield ("a tab dropped on the right side", now() == {"0": [0, 0, 50, 100], "1": [50, 0, 50, 100]} and aim == [50, 0, 50, 100] and active() == "1", (now(), aim, active()))
    pull_down(2, .97, .5)
    yield ("a third one makes three even columns", now() == {"0": [0, 0, 33, 100], "1": [33, 0, 33, 100], "2": [67, 0, 33, 100]}, now())
    page.wait_for_timeout(700)
    size = lambda n: [int(v) for v in app.tmux("display", "-p", "-t", f"=many{n}:", "#{window_width} #{window_height}").split()]
    want = page.evaluate("tabs.slice(0, 3).map(t => t.term.cols)"); got = [size(n)[0] for n in range(3)]
    yield ("tmux has the size of each part", got == want and max(got) < page.evaluate("Math.floor(innerWidth / cell.w / 2.8)"), (got, want))
    page.mouse.click(area["x"] + 100, area["y"] + 200); page.keyboard.type("echo in-first"); page.wait_for_timeout(500)
    have = page.evaluate("tabs.slice(0, 3).map(t => t.rows.map(r => r.textContent).join('').includes('in-first'))")
    yield ("a click chooses the part to type in", have == [True, False, False] and active() == "0", (have, active()))
    page.keyboard.press("Control+4"); page.wait_for_timeout(200); one = now()
    page.keyboard.press("Control+3"); page.wait_for_timeout(200)
    yield ("a tab opens in the active part, a visible one is only chosen", set(one) == {"3", "1", "2"} and one["3"][0] == 0 and now() == one and active() == "2", (one, now(), active()))
    app.tmux("send-keys", "-t", "=many1:", "echo from-outside", "Enter"); page.wait_for_timeout(400)
    yield ("a part that is not active is drawn too", page.evaluate("tabs[1].rows.map(r => r.textContent).join('').includes('from-outside')"))
    page.reload(); page.wait_for_timeout(1200)
    yield ("the layout comes back after a reload", now() == one and active() == "2", (now(), active()))
    line = page.locator(".divider").first.bounding_box(); x, y = line["x"] + 4, area["y"] + 300
    page.mouse.move(x, y); page.mouse.down(); page.mouse.move(area["x"] + area["width"] / 2, y, steps=6); page.wait_for_timeout(250); page.mouse.up(); page.wait_for_timeout(100)
    wide = now(); page.mouse.dblclick(area["x"] + area["width"] / 2, y); page.wait_for_timeout(200)
    yield ("the line resizes, a double click makes it even", wide["3"] == [0, 0, 50, 100] and now() == one, (wide, now()))
    page.mouse.move(x, y); page.mouse.down(); page.mouse.move(area["x"] + 5, y, steps=6); page.wait_for_timeout(250); page.mouse.up(); page.wait_for_timeout(300)
    yield ("the line at an end closes that part", now() == {"1": [0, 0, 50, 100], "2": [50, 0, 50, 100]} and page.evaluate("tabs.length") == 6 and min(size(3)) > 20, (now(), size(3)))
    aim = pull_down(1, .75, .5)
    yield ("in the middle of another part they change places", now() == {"2": [0, 0, 50, 100], "1": [50, 0, 50, 100]}, (now(), aim))
    pull_down(4, .25, .95)
    yield ("a part is divided again, below", now() == {"2": [0, 0, 50, 50], "4": [0, 50, 50, 50], "1": [50, 0, 50, 100]}, now())
    before = now(); pull_down(5, .8, .5, keep=True); page.keyboard.press("Escape"); page.mouse.up(); page.wait_for_timeout(300)
    calm = page.evaluate("dragged === null && $('aim').hidden")
    yield ("a drag that is given up changes nothing", calm and now() == before, (calm, now()))
    page.click("#find"); page.wait_for_timeout(100)
    f, part = page.locator("#finder").bounding_box(), page.evaluate("(() => { const r = active.el.getBoundingClientRect(); return [r.left, r.top, r.right, r.bottom]; })()")
    yield ("the search stands in the active part", part[0] <= f["x"] and f["x"] + f["width"] <= part[2] and part[1] <= f["y"] < part[3], (f, part))
    page.keyboard.press("Escape")
    shapes = []
    for n in range(8):
        page.click("#layout"); page.locator("#layouts button").nth(n).click(); page.wait_for_timeout(150); shapes.append(sorted(page.evaluate("boxes(layout).filter(([t]) => !t.parts).map(([t, b]) => [b.x, b.y, b.w, b.h].map(n => Math.round(n * 100)))")))
        if n == 2: page.wait_for_timeout(300); shot(page, "../.work/three.png"); page.click("#layout"); shot(page, "../.work/layouts.png"); page.keyboard.press("Escape")
    yield ("the ready layouts", [len(s) for s in shapes] == [1, 2, 3, 2, 3, 3, 3, 4] and shapes[2] == [[0, 0, 33, 100], [33, 0, 33, 100], [67, 0, 33, 100]] and shapes[5] == [[0, 0, 50, 100], [50, 0, 50, 50], [50, 50, 50, 50]], shapes)
    who = active(); lists = page.locator(".pick")
    offered = [lists.count(), lists.nth(1).locator("button:not(.sub)").all_inner_texts()]
    ok_empty = list(now()) == [who] and offered == [3, [f"many{n}" for n in range(6) if str(n) != who]]
    yield ("the other parts are empty and offer the tabs", ok_empty, (now(), offered))
    page.reload(); page.wait_for_timeout(1200)
    spot = page.evaluate("Object.values(boxes(layout).filter(([t]) => t.empty)[1][1]).map(n => Math.round(n * 100))")
    want = offered[1][1]; lists.nth(1).locator("button", has_text=want).click(); page.wait_for_timeout(200)
    yield ("a tab chosen in a list goes to that part, also after a reload", now().get(want[4:]) == spot and active() == want[4:] and lists.count() == 2, (now(), spot))
    rest = [t for t in offered[1] if t != want]
    page.locator(".tab .name", has_text=rest[0]).click(); page.wait_for_timeout(200); filled = [lists.count(), len(now())]
    lists.first.locator("text=Close this part").click(); page.wait_for_timeout(200)
    yield ("a click on a tab fills an empty part, and an empty part can be closed", filled == [1, 3] and lists.count() == 0 and len(now()) == 3, (filled, now()))
    page.evaluate("async () => { const t = tabs.find(t => !t.shown); window.gone = t.name; t.close(); useLayout(LAYOUTS[7][1], 4); }"); page.wait_for_timeout(200)
    lists.first.locator("button.sub", has_text=page.evaluate("gone")).click(); page.wait_for_timeout(400)
    yield ("a session without a tab can be chosen too", len(now()) == 4 and page.evaluate("active.name === gone"), now())
    page.evaluate("active.close()"); page.wait_for_timeout(200)
    yield ("closing a tab gives its room to the others", len(now()) == 3 and sum(v[2] * v[3] for v in now().values()) == 10000 and page.evaluate("leaves().includes(active)"), now())
    ring = lambda: page.evaluate("[getComputedStyle(document.querySelector('.tab.on')).outlineColor, getComputedStyle(active.el).boxShadow.split(')')[0] + ')', document.querySelectorAll('.tab.on').length]")
    page.evaluate("colors[active.name] = '#ff7b72'; drawTabs()"); page.mouse.move(5, 400); red = ring(); shot(page, "../.work/ring.png")
    looks = page.evaluate("['.on', '.shown', ':not(.on,.shown)'].map(k => getComputedStyle(document.querySelector('.tab' + k)).backgroundColor)")
    yield ("active, visible and hidden tabs look different", len(set(looks)) == 3, looks)
    page.evaluate("delete colors[active.name]; drawTabs()"); shot(page, "../.work/plain.png"); plain = ring()
    yield ("the active tab has its color all around, and its part too", red == ["rgb(255, 123, 114)"] * 2 + [1] and plain[0] == plain[1] != red[1], (red, plain))
    page.evaluate("useLayout(1, 1)"); page.wait_for_timeout(200); alone = active(); empty = pull_down(int(page.evaluate("tabs.indexOf(active)")), .95, .5)
    yield ("the only tab dragged to a side leaves an empty part", now() == {alone: [50, 0, 50, 100]} and lists.count() == 1, (now(), empty))
    page.evaluate("useLayout(1, 1)"); page.wait_for_timeout(200)
    yield ("back to one tab", list(now().values()) == [[0, 0, 100, 100]] and page.locator(".divider").count() == 0)


def over_text(page, app):
    enter(page, app)
    page.evaluate("async () => { await refresh(); openSession(sessions.find(s => s.name === 'over').id); $('menu').hidePopover(); }")
    page.wait_for_timeout(1800)
    got = page.evaluate("""() => { const g = active.grid.getBoundingClientRect(), W = active.term.cols * cell.w, place = (word, y) => { const row = active.rows[y], w = document.createTreeWalker(row, 4), r = document.createRange();
        for (let n; n = w.nextNode();) { const i = n.data.indexOf(word); if (i >= 0) { r.setStart(n, i); r.setEnd(n, i + word.length); const q = r.getBoundingClientRect(); return [(q.left - g.left) / cell.w, (q.right - g.left) / cell.w]; } } };
      const y = active.texts.findIndex(t => t.includes('sidecar')), p = y + 3, box = active.rows[p].querySelector('b.rtl');
      return { cols: active.term.cols, one: ['sidecar', 'mTLS', 'B'].map(w => place(w, y)), two: ['ambient', 'mTLS', 'B'].map(w => place(w, y + 1)), last: [...active.rows[y + 1].querySelectorAll('b.rtl span')].filter(s => s.textContent.includes('ztunnel')).map(s => s.getBoundingClientRect().right), jump: place('Jump', p), text: place('PERMISSIVE', p), back: box.style.background }; }""")
    shot(page, "../.work/over.png")
    for name in ("one", "two"):
        a, m, b = got[name]
        yield (f"a line between words does not cut the sentence ({name})", got["cols"] - a[1] < 4 and a[0] > m[1] and m[0] > b[1] and a[0] - b[0] < 70, got)
    yield ("the part after a line is on its left", len(got["last"]) == 2 and got["last"][1] < page.evaluate("active.grid.getBoundingClientRect().left + cell.w") + got["two"][1][0] * page.evaluate("cell.w"), got)
    yield ("the button over the text stays, the text is right of it without its color", abs(got["jump"][0] - 43) < .5 and got["text"][0] > 69 and not got["back"], got)


def cell_h(page):
    return page.evaluate("cell.h")


def shot(page, name):
    if shots:
        page.screenshot(path=str(shots / name))


with tempfile.TemporaryDirectory() as folder, sync_playwright() as p:
    app = App(Path(folder) / "home")
    assert app.cli("password", input=PASSWORD + "\n").returncode == 0
    app.start()
    browser = p.chromium.launch()
    try:
        app.tmux("-f", "/dev/null", "new-session", "-d", "-s", "پروژه", "-c", "/", "env PS1='$ ' sh")
        app.tmux("new-session", "-d", "-s", "server", "-c", "/", "env PS1='$ ' sh")
        app.tmux("set", "-g", "status-right", "")
        demo = Path(folder) / "demo"
        demo.write_text("Plain English stays left to right.\nسلام! این خط فارسی از راست شروع می‌شود.\n"
                        "الان داخل tmux برنامهٔ claude را باز کردم و version 2 را نصب کردم.\n"
                        "\x1b[32m✔\x1b[0m build finished   \x1b[33m2 warnings\x1b[0m   https://github.com/MortyTech/WebTerm\n\n"
                        "┌───────────┬─────────┬──────────────────┐\n│ نام       │ status  │ توضیح            │\n├───────────┼─────────┼──────────────────┤\n"
                        "│ سرور اصلی │ \x1b[32mrunning\x1b[0m │ همه چیز درست است │\n│ پشتیبان   │ \x1b[31mstopped\x1b[0m │ دیشب خاموش شد    │\n└───────────┴─────────┴──────────────────┘\n\n")
        # computer
        page = browser.new_page(viewport={"width": 1100, "height": 520}, device_scale_factor=2)
        errors = []
        page.on("pageerror", lambda e: errors.append(str(e)))
        enter(page, app)
        page.click("#menu >> text=server")
        page.click("#add")
        page.click("#menu >> text=پروژه")
        page.wait_for_timeout(700)
        def twice(n, gap, new=None):
            asked = []
            page.once("dialog", lambda d: (asked.append(d.default_value), d.accept(new) if new else d.dismiss()))
            q = page.locator(".tab .name").nth(n).bounding_box()
            page.mouse.move(q["x"] + q["width"] / 2, q["y"] + q["height"] / 2)
            for k in (1, 2):
                page.mouse.down(click_count=k); page.mouse.up(click_count=k); page.wait_for_timeout(gap)
            page.wait_for_timeout(400)
            return asked
        renamed = [twice(0, 120, "box"), page.evaluate("tabs[0].name"), twice(0, 120, "server"), page.evaluate("tabs[0].name")]
        check("double click renames a tab", renamed == [["server"], "box", ["box"], "server"], renamed)
        check("two slow clicks do not", twice(1, 700) == [] and page.evaluate("active.name") == "پروژه")
        page.keyboard.type(f"clear; cat {demo}")
        page.keyboard.press("Enter")
        page.wait_for_timeout(700)
        t = text(page)
        check("output", "سلام! این خط فارسی از راست شروع می‌شود." in t, t)
        check("Persian on the right", page.evaluate("[...document.querySelectorAll('b.rtl i')].some(i => i.getBoundingClientRect().right > innerWidth - 20)"))
        edges = page.evaluate("""() => active.rows.filter(r => /^[┌├└│]/.test(r.textContent)).map(r => {
          const m = r.map.filter(m => /[┐┤┘│]/.test(m.node.data.substr(m.at, m.len))).at(-1), range = document.createRange();
          range.setStart(m.node, m.at); range.setEnd(m.node, m.at + m.len);
          const q = range.getBoundingClientRect(); return (q.left + q.right) / 2; })""")
        check("table lines meet", len(edges) == 6 and max(edges) - min(edges) < 1.5, edges)
        shot(page, "dark.png")
        page.context.grant_permissions(["clipboard-read", "clipboard-write"], origin=app.origin)
        clip = lambda: page.evaluate("navigator.clipboard.readText()")
        page.evaluate("navigator.clipboard.writeText('before')")
        spot = lambda n: page.evaluate("n => { const r = active.rows[n].getBoundingClientRect(); return [r.left, r.right, r.top + r.height / 2]; }", n)
        first = page.evaluate("active.rows.findIndex(r => r.textContent.startsWith('Plain English'))")
        left, right, y = spot(first)
        page.mouse.click(left + 300, y)
        page.wait_for_timeout(200)
        check("a click copies nothing", clip() == "before", clip())
        page.mouse.move(left + 1, y)
        page.mouse.down()
        page.mouse.move(right - 2, y, steps=8)
        page.mouse.up()
        page.wait_for_timeout(200)
        check("selecting copies", clip() == "Plain English stays left to right.", clip())
        look = page.evaluate("[document.querySelector('#toast').hidden, getComputedStyle(document.querySelector('#toast')).opacity]")
        page.wait_for_timeout(1000)
        check("the message is faint and brief", look == [False, "0.5"] and page.evaluate("document.querySelector('#toast').hidden"), look)
        _, _, y2 = spot(first + 1)
        page.mouse.move(right - 1, y2)
        page.mouse.down()
        page.mouse.move(right - 700, y2, steps=8)
        page.mouse.up()
        page.wait_for_timeout(200)
        check("selecting Persian copies", clip() == "سلام! این خط فارسی از راست شروع می‌شود.", clip())
        page.mouse.move(right - 700, y2)
        page.mouse.down()
        page.mouse.move(right - 1, y2, steps=8)
        page.mouse.up()
        page.wait_for_timeout(200)
        check("also from left to right", clip() == "سلام! این خط فارسی از راست شروع می‌شود.", clip())
        page.mouse.move(left + 1, y)
        page.mouse.down()
        page.mouse.move(right - 700, y2, steps=8)
        page.mouse.up()
        page.wait_for_timeout(200)
        check("two lines", clip() == "Plain English stays left to right.\nسلام! این خط فارسی از راست شروع می‌شود.", clip())
        look = """() => { const b = [...document.querySelectorAll('.bar')].map(b => b.getBoundingClientRect());
          return { n: b.length, high: b.every(q => Math.abs(q.height - cell.h) < .1), rows: new Set(b.map(q => Math.round(q.top))).size, color: getComputedStyle(document.querySelector('.bar') || document.body).backgroundColor, wide: Math.max(0, ...b.map(q => q.width)) }; }"""
        page.mouse.move(right - 1, y2 + cell_h(page))
        page.mouse.down()
        page.mouse.move(right - 995, y2 + cell_h(page), steps=8)
        r = page.evaluate(look)
        check("one even highlight over Persian and English", r["n"] == 1 and r["high"] and r["wide"] > 400 and r["color"] == "rgb(56, 87, 126)", r)
        shot(page, "../.work/bar1.png")
        page.mouse.move(right - 900, y2 + 7 * cell_h(page), steps=8)
        r = page.evaluate(look)
        check("only text is highlighted", r["high"] and r["rows"] == 6 and r["wide"] < 700, r)
        shot(page, "../.work/bar2.png")
        page.mouse.up()
        page.mouse.click(left + 300, y)
        page.wait_for_timeout(200)
        check("a click removes the highlight", page.locator(".bar").count() == 0)

        def rectangle(x1, y1, x2, y2, late=False):
            page.mouse.move(x1, y1)
            if not late:
                page.keyboard.down("Alt")
            page.mouse.down()
            if late:
                page.mouse.move(x1 + (x2 - x1) / 2, y1, steps=3)
                page.keyboard.down("Alt")
            page.mouse.move(x2, y2, steps=8)
            page.mouse.up()
            page.keyboard.up("Alt")
            page.wait_for_timeout(200)
        w, h = page.evaluate("[cell.w, cell.h]")
        table = page.evaluate("active.rows.findIndex(r => r.textContent.startsWith('┌'))")
        _, _, yt = spot(table + 1)
        edge = lambda n: page.evaluate("""n => { const row = active.rows[n], g = row.getBoundingClientRect();
          return row.map.filter(m => '│' === m.node.data.substr(m.at, m.len)).map(m => g.left + m.x * cell.w); }""", n)
        bars = edge(table + 1)
        rectangle(bars[1] + w * 2, yt, bars[2], yt + 3 * h)
        check("a rectangle: one column", clip() == "status\n" + "─" * round((bars[2] - bars[1]) / w - 2) + "\nrunning\nstopped", clip())
        shot(page, "../.work/block.png")
        rectangle(bars[0] + w, yt + 3 * h, bars[1], yt + 2 * h)
        check("a rectangle: Persian, dragged upwards", [s.strip() for s in clip().split("\n")] == ["سرور اصلی", "پشتیبان"], clip())
        rectangle(bars[0], yt + 2 * h, bars[2], yt + 3 * h, late=True)
        lines = clip().split("\n")
        check("a rectangle: Alt pressed late, blanks kept", len(lines) == 2 and lines[0].index("running") == lines[1].index("stopped"), clip())
        page.evaluate("navigator.clipboard.writeText('before')")
        page.keyboard.press("Control+c")
        page.wait_for_timeout(200)
        check("Ctrl+C copies the rectangle", "running" in clip() and page.locator(".bar").count() == 1, clip())
        page.keyboard.press("a")
        page.keyboard.press("Backspace")
        page.wait_for_timeout(200)
        check("typing keeps the highlight", page.locator(".bar").count() == 1)
        page.mouse.click(left + 300, y)
        page.wait_for_timeout(100)
        check("a click removes the rectangle", page.locator(".bar").count() == 0)
        page.keyboard.down("Alt")
        page.mouse.click(left + 300, y)
        page.keyboard.up("Alt")
        check("Alt+click selects nothing", page.locator(".bar").count() == 0)
        # The wheel: slow notches, a slow and a normal swipe, a large step, sideways.
        turns = lambda deltas, gap, x=0: page.evaluate("""async ([deltas, gap, x]) => {
          const old = active.send; let lines = 0;
          active.send = m => { if (m.t === 'scroll') lines += m.lines; return true; };
          for (const d of deltas) { active.el.dispatchEvent(new WheelEvent('wheel', { deltaY: d, deltaX: x, bubbles: true, cancelable: true })); await new Promise(f => setTimeout(f, gap)); }
          await new Promise(f => setTimeout(f, 200)); active.send = old; return lines; }""", [deltas, gap, x])
        speeds = [turns([4] * 5, 180), turns([-1] * 3, 180), turns([3] * 20, 16), turns([12] * 20, 16), turns([100], 0), turns([1] * 5, 16, 9)]
        check("slow scrolling moves too", speeds[:2] == [-5, 3] and -8 <= speeds[2] <= -5 and -26 <= speeds[3] <= -20 and speeds[4] in (-6, -7) and speeds[5] == 0, speeds)
        # Selections stay on their text while it scrolls: tmux history, then a program that scrolls itself.
        fake = Path(folder) / "fake.py"
        fake.write_text("""import os, re, sys, termios, tty
rows, at = os.get_terminal_size().lines, 60
def draw():
    body = [("خط شماره %d متن فارسی" if i % 3 == 0 else "" if i % 7 == 0 else "}" if i % 5 == 0 else "row %d of the long text") % ((i,) if i % 3 == 0 or i % 7 and i % 5 else ()) for i in range(at, at + rows - 4)]
    sys.stdout.write("\\x1b[H" + "".join(l + "\\x1b[K\\r\\n" for l in ["the title", *body, "─" * 60, "> input"]) + "at %d\\x1b[K" % at); sys.stdout.flush()
old = termios.tcgetattr(0); tty.setraw(0)
sys.stdout.write("\\x1b[?1049h\\x1b[?1000h\\x1b[?1006h"); draw()
try:
    while b"q" not in (data := os.read(0, 4096)):
        for up in re.findall(rb"\\x1b\\[<6([45]);", data):
            at = max(0, min(200, at + (3 if up == b"5" else -3))); draw()
finally:
    sys.stdout.write("\\x1b[?1000l\\x1b[?1006l\\x1b[?1049l"); sys.stdout.flush(); termios.tcsetattr(0, 0, old)
""")
        long = lambda i: (f"خط شماره {i} متن فارسی" if i % 3 == 0 else "" if i % 7 == 0 else "}" if i % 5 == 0 else f"row {i} of the long text")
        lit = """() => { const g = active.grid.getBoundingClientRect(); return [...document.querySelectorAll('.bar')].map(b => { const q = b.getBoundingClientRect();
          return active.rows.slice(Math.round((q.top - g.top) / cell.h), Math.round((q.bottom - g.top) / cell.h)).map(r => r.textContent.trim()); }).flat(); }"""
        find = lambda t: page.evaluate("t => { const r = active.rows.find(r => r.textContent.trim() === t)?.getBoundingClientRect(); return r ? [r.left, r.right, r.top + r.height / 2] : null; }", t)
        def wheel(lines):
            page.mouse.wheel(0, lines * h + (2 if lines > 0 else -2))
            page.wait_for_timeout(1300)
        for name, start, begin in (("tmux", f"clear; seq 0 90 | sed 's/^/number /'", 80), ("program", f"{sys.executable} {fake}", 64)):
            page.keyboard.type(start)
            page.keyboard.press("Enter")
            page.wait_for_timeout(900)
            say = (lambda i: f"number {i}") if name == "tmux" else long
            a, b, ya = find(say(begin))
            page.mouse.move(a + 1, ya)
            page.mouse.down()
            page.mouse.move(a + 30 * w, ya + 2 * h, steps=6)
            page.mouse.up()
            page.wait_for_timeout(150)
            want = [say(i) for i in range(begin, begin + 3)]
            check(f"{name}: selected", clip().split("\n") == want, clip())
            marked = [t for t in want if t]
            before = page.evaluate(lit)
            wheel(-4)
            after = page.evaluate(lit)
            moved = find(say(begin))
            check(f"{name}: the highlight stays on its text", before == marked and after == marked and moved and moved[2] > ya + h, (before, after, moved, ya))
            shot(page, f"../.work/{name}.png")
            wheel(-60 if name == "tmux" else -14)
            gone = page.evaluate(lit)
            wheel(60 if name == "tmux" else 14)
            wheel(2)
            check(f"{name}: also after going away and back", gone == [] and page.evaluate(lit) == marked, (gone, page.evaluate(lit)))
            wheel(-30 if name == "tmux" else 6)
            for block in (False, True):
                top = int(page.evaluate("active.rows.slice(1).map(r => /(\\d+)/.exec(r.textContent)).find(Boolean)[1]"))
                first = next(i for i in range(top + 1, top + 9) if "of" in say(i) or "number" in say(i))
                a, b, ya = find(say(first))
                page.mouse.move(a + 1, ya)
                if block:
                    page.keyboard.down("Alt")
                page.mouse.down()
                page.mouse.move(a + 40 * w, ya + h, steps=4)
                page.mouse.move(a + 40 * w, ya + h + 1)
                page.mouse.wheel(0, (20 if name == "tmux" else 10) * h)
                page.wait_for_timeout(2500)
                page.mouse.up()
                page.keyboard.up("Alt")
                page.wait_for_timeout(200)
                got = clip().split("\n")
                if block and name == "program":      # Persian is on the right, outside the rectangle
                    good = [say(i) if i % 3 else "" for i in range(first, first + len(got))]
                else:
                    good = [say(i) for i in range(first, first + len(got))]
                check(f"{name}: scrolling while dragging takes more{' (rectangle)' if block else ''}", len(got) > 8 and got == good, got)
                shot(page, f"../.work/{name}-{block}.png")
                wheel(-(20 if name == "tmux" else 10))
            page.mouse.click(a + 300, ya)
            page.wait_for_timeout(100)
            check(f"{name}: a click removes the highlight", page.locator(".bar").count() == 0)
            page.keyboard.press("q")
            page.wait_for_timeout(400)
        page.keyboard.type(f"clear; cat {demo}")
        page.keyboard.press("Enter")
        page.wait_for_timeout(600)
        page.mouse.dblclick(left + 20, y)
        page.wait_for_timeout(200)
        check("double click copies a word", clip().strip() == "Plain", clip())
        page.keyboard.type("x")
        page.wait_for_timeout(200)
        check("typing goes on after selecting", text(page).split("\n")[-3:] != [] and "$ x" in text(page), text(page)[-60:])
        page.keyboard.press("Backspace")
        page.evaluate("tabs[1].state = undefined; usage = { session: { used: 9, resets: Date.now() / 1000 + 11400 }, week: { used: 72, resets: Date.now() / 1000 + 400000 } }; drawTabs()")
        meter = [page.locator("#usage").is_hidden()]
        page.evaluate("tabs[1].state = 'busy'; drawTabs()")
        page.wait_for_timeout(200)
        meter += [page.locator("#usage").inner_text().split(), page.locator(".meter.high").count(), "resets in 3h 10m" in page.locator("#usage").get_attribute("title"), "resets in 4d 15h" in page.locator("#usage").get_attribute("title")]
        check("the usage of the plan, only for Claude Code", meter == [True, ["5h", "9%", "Week", "72%"], 1, True, True], meter)
        shot(page, "../.work/usage.png")
        sizes = page.evaluate("[...document.querySelectorAll('.meter')].map(m => m.getBoundingClientRect().width)")
        check("both usage bars have one length", abs(sizes[0] - sizes[1]) < .5, sizes)
        bell = "getComputedStyle(document.querySelector('#alerts svg'))"
        off = page.evaluate(f"[{bell}.fill, document.querySelector('#alerts').getAttribute('aria-pressed')]")
        page.evaluate("document.querySelector('#alerts').setAttribute('aria-pressed', true)")
        on = page.evaluate(f"[{bell}.fill === getComputedStyle(document.querySelector('#alerts')).color && {bell}.fill !== getComputedStyle(document.querySelector('#look')).color, {bell}.fill]")
        check("the bell is empty when off and full when on", off == ["none", "false"] and on[0], (off, on))
        shot(page, "../.work/usage2.png")
        page.evaluate("document.querySelector('#alerts').setAttribute('aria-pressed', false)")
        page.click("#usage")
        page.wait_for_timeout(200)
        shot(page, "../.work/usage3.png")
        dots = page.evaluate("""() => { tabs[0].state = 'busy'; tabs[1].state = 'ask'; drawTabs(); const look = s => getComputedStyle(document.querySelector('.dot.' + s));
          const probe = document.createElement('i'); probe.style.color = palette(174); document.body.append(probe); const star = getComputedStyle(probe).color; probe.remove();
          return [look('busy').backgroundColor === star, look('busy').animationName, look('ask').backgroundColor]; }""")
        check("a working tab has Claude's star", dots == [True, "busy", "rgb(255, 180, 84)"], dots)
        seen = page.evaluate("""async () => { const seen = [], d = document.querySelector('.dot.busy'), a = d.getAnimations()[0]; a.pause();
          for (let t = 0; t < 14; t++) { a.currentTime = (t + .5) * 2000 / 14 + 2000 + a.effect.getComputedTiming().delay; seen.push(-parseFloat(getComputedStyle(d).maskPosition) / 16); } a.play(); return seen.join(''); }""")
        check("the star changes like Claude's", seen == "00012345554321", seen)
        shot(page, "../.work/dots.png")
        page.evaluate("setTheme('paper'); tabs[1].state = 'idle'; tabs[1].alert = 'done'; drawTabs()")
        page.wait_for_timeout(900)
        shot(page, "../.work/dots2.png")
        page.evaluate("tabs.forEach(t => { t.state = undefined; t.alert = null; }); drawTabs()")
        page.wait_for_timeout(200)
        shot(page, "light.png")
        page.evaluate("setTheme('midnight')")
        problems, seen = [], set()
        for n in range(page.evaluate("FONTS.length")):
            page.click("#look")
            if n == 0:
                page.wait_for_timeout(500)
                shot(page, "fonts.png")
            page.locator("#fonts button").nth(n).click()
            page.keyboard.press("Escape")
            page.wait_for_timeout(250)
            r = page.evaluate("""() => { const w = active.rows.map(r => [...r.querySelectorAll('b.rtl')]).flat();
              return { id: font.id, loaded: document.fonts.check(`14px ${font.id}Grid`, 'سلام'), used: getComputedStyle(active.grid).fontFamily.split(',')[0],
                widths: w.map(b => Math.round(b.firstChild.getBoundingClientRect().width * 10)).join(), squeezed: w.some(b => !b.parentElement.textContent.includes('│') && b.innerHTML.includes('scaleX')), cell: cell.w }; }""")
            if not r["loaded"] or r["used"] != r["id"] + "Grid" or r["squeezed"]:
                problems.append(r)
            seen.add(r["widths"])
        check("nine fonts, each different", not problems and len(seen) == 9, (problems, len(seen)))
        page.reload()
        page.wait_for_timeout(900)
        check("the font is remembered", page.evaluate("[font.id, getComputedStyle(active.grid).fontFamily.split(',')[0]]") == ["VazirCode", "VazirCodeGrid"])
        shot(page, "../.work/code.png")
        page.click("#look")
        page.locator("#fonts button").nth(0).click()
        still = page.is_visible("#looks"); page.keyboard.press("Escape"); page.wait_for_timeout(100)
        check("the menu of the look stays open to try some, then the typing goes on", still and not page.is_visible("#looks") and page.evaluate("document.activeElement === active.term.textarea"))
        page.wait_for_timeout(200)
        page.keyboard.press("Control+Digit1")
        check("Ctrl+1", page.evaluate("active.name") == "server")
        check("no key bar on a computer", not page.locator("#keys").is_visible() and page.locator("#look").is_visible())
        page.close()
        # phone
        phone = browser.new_context(**p.devices["Pixel 7"])
        page = phone.new_page()
        page.on("pageerror", lambda e: errors.append(str(e)))
        enter(page, app)
        page.tap("#menu >> text=پروژه")
        page.wait_for_timeout(800)
        check("fits the phone", page.evaluate("document.documentElement.scrollWidth <= innerWidth && active.term.cols >= 40"), page.evaluate("active.term.cols"))
        page.tap(".screen:not(.hide)")
        page.wait_for_timeout(200)
        check("tap focuses the terminal", page.evaluate("document.activeElement === active.term.textarea"))
        page.keyboard.type("echo one")
        page.tap("#keys >> text=Ctrl")
        page.keyboard.type("u")
        page.keyboard.type("echo n-$((40+2)) سلام")
        page.keyboard.press("Enter")
        page.wait_for_timeout(500)
        t = text(page)
        check("sticky Ctrl and typing", "n-42 سلام" in t and "one" not in t.split("n-42")[0].split("\n")[-1], t)
        check("Ctrl goes off again", page.get_attribute("#keys [data-ctrl]", "aria-pressed") == "false")
        first = page.evaluate("[...document.querySelectorAll('#keys button')].slice(0, 2).map(b => b.textContent)")
        page.evaluate("window.sentBytes = []; const send = active.sendBytes; active.sendBytes = function (d) { sentBytes.push(...d); return send.call(this, d); }; 0")
        page.tap("#keys >> text=⇧⏎")
        check("new line key comes second and sends Shift+Enter", first == ["⌨", "⇧⏎"] and page.evaluate("sentBytes") == [27, 13], first)
        page.tap("#keys >> text=↑")
        page.wait_for_timeout(300)
        page.tap("#keys >> text=^C")
        check("keyboard stays open", page.evaluate("document.activeElement === active.term.textarea"))
        page.keyboard.type("clear; ls -d ")
        with page.expect_file_chooser() as chooser:
            page.tap("#keys >> text=📎")
        icons = Path(__file__).parent.parent / "src/webterm/static"
        chooser.value.set_files([icons / "icon-192.png", icons / "icon-512.png"])
        page.wait_for_timeout(1000)
        page.keyboard.press("Enter")
        page.wait_for_timeout(500)
        t, saved = text(page).replace("\n", ""), sorted((app.home / "images").glob("image-*.png"))
        check("images from the gallery", len(saved) == 2 and {f.read_bytes() for f in saved} == {(icons / n).read_bytes() for n in ("icon-192.png", "icon-512.png")}
              and all(f.name in t for f in saved) and "No such file" not in t, t)
        phone.grant_permissions(["clipboard-read", "clipboard-write"], origin=app.origin)
        page.evaluate("navigator.clipboard.writeText('echo سلام paste-$((3+4))')")
        page.keyboard.type("clear; ")
        page.tap("#keys >> text=Paste")
        page.wait_for_timeout(400)
        page.keyboard.press("Enter")
        page.wait_for_timeout(400)
        check("paste text", "سلام paste-7" in text(page), text(page))
        page.evaluate("fetch('/static/icon-192.png').then(r => r.blob()).then(b => navigator.clipboard.write([new ClipboardItem({'image/png': b})]))")
        page.wait_for_timeout(300)
        page.tap("#keys >> text=Paste")
        page.wait_for_timeout(1000)
        check("paste an image", len(list((app.home / "images").glob("image-*.png"))) == 3, page.locator("#toast").text_content() if page.locator("#toast").count() else "")
        page.tap("#keys >> text=^C")
        line = "مشکل نوشتن در فارسی رو میتونی ببینی در این متن"
        page.evaluate("t => active.term.paste('clear; echo ' + t)", line)
        page.keyboard.press("Enter")
        page.wait_for_timeout(500)
        ratio = page.evaluate("""t => { const b = [...document.querySelectorAll('.screen:not(.hide) b.rtl')].find(b => b.textContent.trim() === t);
          return b && b.firstChild.getBoundingClientRect().width / (t.length * cell.w); }""", line)
        check("Persian nearly fills its columns", ratio and 0.88 < ratio < 1.05, ratio)
        gaps = page.evaluate("""t => { const b = [...document.querySelectorAll('.screen:not(.hide) b.rtl')].find(b => b.textContent.trim() === t), out = [];
          for (const s of b.firstChild.children) { const n = s.firstChild; for (let i = 0; i < n.length; i++) if (n.data[i] === " ") {
            const r = document.createRange(); r.setStart(n, i); r.setEnd(n, i + 1); out.push(r.getBoundingClientRect().width / cell.w); } } return out; }""", line)
        check("all spaces are equal", len(gaps) == line.count(" ") and max(gaps) - min(gaps) < 0.02 and abs(gaps[0] - 1) < 0.05, gaps)
        shot(page, "../.work/fa.png")
        # words already written stay in place while the next ones are typed
        page.evaluate("active.term.paste('clear; cat')")
        page.keyboard.press("Enter")
        page.wait_for_timeout(300)
        moved, before = [], []
        for n in range(1, len(line) + 1):
            page.evaluate("t => active.term.input(t)", line[n - 1])
            page.wait_for_timeout(60)
            now = page.evaluate("""() => active.rows[active.term.buffer.active.cursorY].map.filter(m => m.node.parentElement.closest('b.rtl')).map(m => {
              const r = document.createRange(); r.setStart(m.node, m.at); r.setEnd(m.node, m.at + m.len); return r.getBoundingClientRect().right; })""")
            starts = [k for k in range(n - 1) if (k == 0 or line[k - 1] == " ") and " " in line[k:n - 1]]
            moved += [(n, k, before[k] - now[k]) for k in starts if abs(before[k] - now[k]) > 0.3]
            before = now
        check("typed words stay in place", len(before) >= len(line) and not moved, (len(before), len(moved), moved[:4]))
        page.tap("#keys >> text=^C")
        # tall and deep letters must not be cut off by the row
        page.evaluate("active.term.paste('clear; echo آگچژیِلًأ عمیق حجّ')")
        page.keyboard.press("Enter")
        page.wait_for_timeout(400)
        check("letters are not cut off", page.evaluate("[...document.querySelectorAll('.screen:not(.hide) .r, .screen:not(.hide) b.rtl')].every(e => getComputedStyle(e).overflow === 'visible')"))
        shot(page, "../.work/tall.png")
        page.keyboard.type("clear; seq 200")
        page.keyboard.press("Enter")
        page.wait_for_timeout(500)
        cdp = phone.new_cdp_session(page)

        def swipe(y1, y2, steps=10):
            cdp.send("Input.dispatchTouchEvent", {"type": "touchStart", "touchPoints": [{"x": 120, "y": y1}]})
            for i in range(1, steps + 1):
                cdp.send("Input.dispatchTouchEvent", {"type": "touchMove", "touchPoints": [{"x": 120, "y": y1 + (y2 - y1) * i / steps}]})
                page.wait_for_timeout(15)
            cdp.send("Input.dispatchTouchEvent", {"type": "touchEnd", "touchPoints": []})

        swipe(200, 500)
        page.wait_for_timeout(1500)
        up = text(page)
        check("swipe scrolls back", "200" not in up.split(), up[-80:])
        for _ in range(4):
            swipe(550, 150)
            page.wait_for_timeout(500)
        check("swipe goes forward again", "200" in text(page).split(), text(page)[-80:])
        page.tap("#keys >> text=^C")
        # Sideways: wheel events to the side, for programs that read the mouse. Elsewhere nothing happens.
        def drag(x1, y1, x2, y2, steps=12):
            for i in range(steps + 1):
                cdp.send("Input.dispatchTouchEvent", {"type": "touchMove" if i else "touchStart", "touchPoints": [{"x": x1 + (x2 - x1) * i / steps, "y": y1 + (y2 - y1) * i / steps}]})
                page.wait_for_timeout(20)
            page.wait_for_timeout(150)       # stops before letting go: no glide
            cdp.send("Input.dispatchTouchEvent", {"type": "touchEnd", "touchPoints": []})
            page.wait_for_timeout(300)
        page.wait_for_timeout(300); before = text(page); drag(300, 200, 100, 210); got = [text(page) == before]
        page.evaluate("active.term.paste(\"clear; stty -echo -icanon; printf '\\\\033[?1000h\\\\033[?1006h'; cat -v\")"); page.keyboard.press("Enter"); page.wait_for_timeout(500)
        def events():
            return re.findall(r"\[<(\d+);\d+;(\d+)", re.sub(r"\s", "", text(page)))
        drag(300, 200, 100, 215); left = events(); drag(100, 200, 200, 190); right = events()[len(left):]; drag(200, 200, 210, 300); down = events()[len(left) + len(right):]
        cells = page.evaluate("[200 / cell.w, 100 / cell.w]")
        got += [{b for b, _ in left} == {"67"}, len({y for _, y in left}) == 1, abs(len(left) - cells[0]) <= 1.5, {b for b, _ in right} == {"66"}, abs(len(right) - cells[1]) <= 1.5, {b for b, _ in down} == {"64"}]
        check("a sideways swipe scrolls sideways, and only that", all(got), (got, len(left), len(right), cells, down))
        page.tap("#keys >> text=^C"); page.evaluate("active.term.paste(\"stty echo icanon; printf '\\\\033[?1000l\\\\033[?1006l'; clear\")"); page.keyboard.press("Enter"); page.wait_for_timeout(300)
        # a phone keyboard: words are composed, corrected and deleted in the field
        page.evaluate("active.term.textarea.blur()")
        page.touchscreen.tap(150, 300)
        page.wait_for_timeout(200)
        check("tap opens the field again", page.evaluate("document.activeElement === active.term.textarea"))
        page.evaluate("active.openKeyboard()")
        compose = lambda t: cdp.send("Input.imeSetComposition", {"text": t, "selectionStart": len(t), "selectionEnd": len(t)})
        page.keyboard.type("clear")
        page.keyboard.press("Enter")
        page.wait_for_timeout(300)
        for word in ("e", "ec", "echo"):
            compose(word)
        page.wait_for_timeout(300)
        check("letters show before the word is finished", "echo" in text(page), text(page))
        cdp.send("Input.insertText", {"text": "echo "})
        for word in ("س", "سل", "سلن"):
            compose(word)
        cdp.send("Input.insertText", {"text": "سلام می‌شود"})          # corrected by the keyboard
        page.wait_for_timeout(300)
        page.keyboard.press("Enter")
        page.wait_for_timeout(400)
        lines = [l.strip() for l in text(page).split("\n")]
        check("composed and corrected words", "سلام می‌شود" in lines and "سلن" not in text(page), lines[:4])
        compose("abc")
        cdp.send("Input.insertText", {"text": "abc"})
        for _ in range(5):                                             # more than there is
            page.evaluate("document.execCommand('delete')")
        cdp.send("Input.insertText", {"text": "echo gone-$((1+1))"})
        page.keyboard.press("Enter")
        page.wait_for_timeout(400)
        check("deleting", "gone-2" in text(page).split() and "abc" not in text(page), text(page))
        page.keyboard.type("clear; echo A,  b. C! 'x y'")            # keys with a real key code
        page.keyboard.press("Enter")
        page.wait_for_timeout(400)
        page.evaluate("sentBytes.length = 0")
        page.keyboard.type("a B, c.")
        check("every key is sent once", page.evaluate("String.fromCharCode(...sentBytes)") == "a B, c.", page.evaluate("String.fromCharCode(...sentBytes)"))
        page.keyboard.press("Enter")
        page.set_viewport_size({"width": 412, "height": 420})
        page.wait_for_timeout(500)
        box = page.evaluate("(() => { const c = document.querySelector('.screen:not(.hide) .cursor').getBoundingClientRect(), k = document.querySelector('#keys').getBoundingClientRect(); return [c.bottom, k.top, k.bottom]; })()")
        check("typing stays above the keyboard", box[0] <= box[1] + 1 and box[2] <= 421, box)
        page.set_viewport_size({"width": 412, "height": 839})
        page.wait_for_timeout(300)
        page.tap("#keys >> text=^C")
        # The dot of an answer stands at the start of its line: on the right for Persian. When it blinks, the text stays.
        page.evaluate("autoRtl = true")
        answer = Path(folder) / "answer"
        answer.write_text("● سلام، این جواب است.\n  این هم خط دوم همان جواب است.\n● An English answer.\n")
        page.keyboard.type(f"clear; cat {answer}; sleep 2; printf '\\033[H '; sleep 2")
        page.keyboard.press("Enter")
        page.wait_for_timeout(1200)
        where = "(y, c) => { const m = active.rows[y].map.find(m => m.node.data[m.at] === c), r = document.createRange(); r.setStart(m.node, m.at); r.setEnd(m.node, m.at + 1); const q = r.getBoundingClientRect(), g = active.grid.getBoundingClientRect(); return [q.left - g.left, g.right - q.right]; }"
        spot = lambda y, c: page.evaluate(f"([y, c]) => ({where})(y, c)", [y, c])
        dots, text = [spot(0, "●"), spot(2, "●")], spot(0, "س")
        shot(page, "../.work/dot.png")
        page.wait_for_timeout(1900)
        got = [dots[0][1] < 25, dots[0][0] > text[0], dots[1][0] < 2, page.evaluate("active.rows[0].textContent.includes('●')"), abs(spot(0, "س")[0] - text[0]) < 1]
        check("the dot of a Persian answer is on the right", got == [True, True, True, False, True], (got, dots, text))
        page.wait_for_timeout(1800)
        # Switches and paths in a Persian sentence keep their dashes and slashes on the left.
        line = "مثل `--output` که میشه -o یا --column NAME و /restart بزن"
        (Path(folder) / "switch").write_text(line + "\n")
        page.set_viewport_size({"width": 900, "height": 700}); page.wait_for_timeout(500)
        page.keyboard.type(f"clear; cat {folder}/switch"); page.keyboard.press("Enter"); page.wait_for_timeout(900)
        order = page.evaluate("""() => { const r = document.createRange(), seen = [];
          for (const m of active.rows[0].map) { r.setStart(m.node, m.at); r.setEnd(m.node, m.at + m.len); seen.push([r.getBoundingClientRect().left, m.node.data.substr(m.at, m.len)]); }
          return seen.sort((a, b) => a[0] - b[0]).map(x => x[1]).join(''); }""")
        shot(page, "../.work/switch.png")
        kept = page.evaluate("active.rows[0].map.map(m => m.node.data.substr(m.at, m.len)).join('').trimEnd()")
        check("switches in a Persian line", all(w in order for w in ("`--output`", " -o ", " --column NAME ", " /restart ")) and kept == line, order)
        # Every emoji must take as many columns here as in tmux: then the bar after it stands in the same place.
        signs = ["\u26a0\ufe0f", "\u26a0", "\u2764\ufe0f", "1\ufe0f\u20e3", "\u2705", "\U0001f44d\U0001f3fd", "\U0001f468\u200d\U0001f4bb", "\U0001f1ee\U0001f1f7", "\U0001f680", "\u0633\u0644\u0627\u0645", "e\u0301", "\u4e2d"]
        page.evaluate("autoRtl = false")
        lines = Path(folder) / "emoji"
        lines.write_text("".join(f"\x1b[48;5;237m{s}|  CREATE_FAILED\x1b[0m\n" for s in signs))
        page.keyboard.type(f"clear; cat {lines}")
        page.keyboard.press("Enter")
        page.wait_for_timeout(900)
        look = lambda: page.evaluate("n => active.rows.slice(0, n).map(r => { const m = r.map.find(m => m.node.data[m.at] === '|'); return [m?.x, r.textContent.split('|')[0]]; })", len(signs))
        first = look()
        page.set_viewport_size({"width": 1000, "height": 520}); page.wait_for_timeout(700)
        again = look()
        check("emoji stay the same when tmux draws the screen again", first == again and [t for _, t in first][:2] == signs[:2] and [t for _, t in first][3:9] == signs[3:9], (first, again))
        here = [x for x, _ in first]
        there = []
        for n, s in enumerate(signs):
            app.tmux("new-session", "-d", "-s", f"sign{n}", "-x", "40", "-y", "5", f"printf '%s' '{s}'; sleep 9")
            page.wait_for_timeout(200)
            there.append(int(app.tmux("display-message", "-p", "-t", f"=sign{n}:", "#{cursor_x}")))
            app.tmux("kill-session", "-t", f"=sign{n}")
        check("emoji take the same columns as in tmux", here == there, (here, there))
        shot(page, "../.work/emoji.png")
        page.evaluate("autoRtl = true")
        # A page without a size must not shrink the session for the others.
        size = lambda: app.tmux("display-message", "-p", "-t", "=server:", "#{window_width}x#{window_height}").strip()
        hidden = browser.new_page(viewport={"width": 1000, "height": 520})
        enter(hidden, app)
        hidden.evaluate("document.querySelector('#screens').style.display = 'none'")
        hidden.click("#menu >> text=server")
        hidden.wait_for_timeout(900)
        got = [hidden.evaluate("!active.ws")]
        hidden.evaluate("document.querySelector('#screens').style.display = ''")
        hidden.wait_for_timeout(900)
        whole = size(); got += [hidden.evaluate("active.open()"), int(whole.split("x")[0]) > 80]
        hidden.evaluate("document.querySelector('#screens').style.display = 'none'")
        hidden.wait_for_timeout(900)
        got.append(size() == whole)
        hidden.add_init_script("addEventListener('DOMContentLoaded', () => { document.querySelector('#screens').style.display = 'none'; })")
        hidden.reload()
        hidden.wait_for_timeout(1500)
        got += [hidden.evaluate("active.open()"), size() == whole]      # loaded in the background: connected, with the old size
        check("a page without a size does not shrink the session", got == [True] * 6, (got, whole, size()))
        hidden.close()
        # Columns made with blanks, in Persian: from right to left, and the arrows point to the next word.
        flow = Path(folder) / "flow"
        flow.write_text("  مسیر DSR\n\n  رفت:     کاربر → Loxi → نود   (IP مقصد همان IP لودبالانسر می‌ماند)\n  برگشت:   نود → مستقیم اینترنت   (با IP لودبالانسر به‌عنوان فرستنده)\n\n  Settings → Users\n")
        page.evaluate("p => active.term.paste('clear; cat ' + p)", str(flow)); page.keyboard.press("Enter"); page.wait_for_timeout(600)
        got = page.evaluate("""() => active.rows.filter(r => /رفت|برگشت/.test(r.textContent)).map(r => { const edge = active.grid.getBoundingClientRect().left + active.term.cols * cell.w;
          return { right: [...r.querySelectorAll('b.rtl i')].map(i => +((edge - i.getBoundingClientRect().right) / cell.w).toFixed(1)), left: [...r.querySelectorAll('b.rtl i')].map(i => i.getBoundingClientRect().left),
            text: r.textContent.trim().split(/ {2,}/)[0], arrows: [...r.querySelectorAll('span')].filter(s => s.style.transform === 'scaleX(-1)').map(s => s.textContent).join('') }; })""")
        shot(page, "../.work/flow.png")
        check("Persian columns go from right to left", len(got) == 2 and all(g["right"][0] == 0 and g["right"][1] == 9 and g["left"] == sorted(g["left"], reverse=True) for g in got) and [g["arrows"] for g in got] == ["→→", "→"], got)
        check("an arrow in English stays", page.evaluate("active.rows.find(r => /Settings/.test(r.textContent)).querySelector('[style*=scaleX]') === null"))
        # The menu of a tab: pin, rename, color.
        pinned = browser.new_page(viewport={"width": 1000, "height": 520}, device_scale_factor=2)
        pinned.on("pageerror", lambda e: errors.append(str(e)))
        enter(pinned, app)
        pinned.click("#menu >> text=server"); pinned.click("#add"); pinned.click("#menu >> text=پروژه"); pinned.wait_for_timeout(500)
        names = lambda: pinned.evaluate("tabs.map(t => t.name)")
        menu = lambda name: pinned.locator(".tab", has_text=name).click(button="right")
        menu("پروژه"); got = [names(), pinned.locator("#colors .item").all_inner_texts()]
        shot(pinned, "../.work/tabmenu.png")
        pinned.click("#colors >> text=Pin"); got.append(names())
        pinned.locator(".tab", has_text="پروژه").click(button="middle"); got.append(len(names()))
        shot(pinned, "../.work/pinned.png")
        pinned.reload(); pinned.wait_for_timeout(900); got += [names(), pinned.locator(".x.pin").count()]
        check("a pinned tab stands first, cannot be closed, and is remembered", got == [["server", "پروژه"], ["Pin", "Rename…"], ["پروژه", "server"], 2, ["پروژه", "server"], 1], got)
        # Neither the pinned tab nor another one dragged over it may move it, not even for a moment.
        shown = lambda: pinned.locator(".tab .name").all_inner_texts()
        def pull_tab(a, b):
            a, b = [pinned.locator(".tab").nth(n).bounding_box() for n in (a, b)]
            pinned.mouse.move(a["x"] + 60, a["y"] + 18); pinned.mouse.down()
            pinned.mouse.move(a["x"] + 75, a["y"] + 18, steps=3); pinned.mouse.move(b["x"] + 20 if b["x"] < a["x"] else b["x"] + b["width"] - 20, b["y"] + 18, steps=6)
            pinned.wait_for_timeout(200); during = shown()
            pinned.mouse.up(); pinned.wait_for_timeout(200)
            return [during, shown()]
        got = [pull_tab(0, 1), pull_tab(1, 0)]
        menu("پروژه"); pinned.click("#colors >> text=Unpin")
        got.append(pull_tab(1, 0)[1])
        menu("پروژه"); pinned.click("#colors >> text=Pin"); pinned.wait_for_timeout(100)
        check("a pinned tab does not move", got == [[["پروژه", "server"]] * 2] * 2 + [["server", "پروژه"]], got)
        pinned.once("dialog", lambda d: d.accept("renamed"))
        menu("پروژه"); pinned.click("#colors >> text=Rename"); pinned.wait_for_timeout(600); got = [names(), pinned.locator(".x.pin").count()]
        pinned.once("dialog", lambda d: d.accept("پروژه"))
        menu("renamed"); pinned.click("#colors >> text=Rename"); pinned.wait_for_timeout(600); got.append(names())
        menu("پروژه"); pinned.click("#colors [title='Color 1']"); got.append(pinned.evaluate("!!colors['پروژه']"))
        menu("پروژه"); pinned.click("#colors >> text=Unpin"); got.append(pinned.locator(".x.pin").count())
        check("rename keeps the pin, color and unpin work", got == [["renamed", "server"], 1, ["پروژه", "server"], True, 0], got)
        # More tabs than fit: the wheel of a mouse over them moves them, also after they are drawn again.
        pinned.set_viewport_size({"width": 260, "height": 520}); pinned.wait_for_timeout(300)
        at = lambda: pinned.evaluate("Math.round($('tabs').scrollLeft)")
        most = pinned.evaluate("$('tabs').scrollWidth - $('tabs').clientWidth")
        pinned.evaluate("$('tabs').scrollLeft = 0")
        q = pinned.locator("#tabs").bounding_box(); pinned.mouse.move(q["x"] + 40, q["y"] + 18)
        got = [at()]
        for x, y in ((0, 4), (0, 1000), (0, -1000), (30, 0)):
            pinned.mouse.wheel(x, y); pinned.wait_for_timeout(300); got.append(at())
        pinned.evaluate("drawTabs()"); got.append(at())
        check("the mouse wheel moves the tabs", most > 80 and got == [0, 80, most, 0, 30, 30], (got, most))
        pinned.close()
        # A line between words, and the button that Claude Code lays over the text.
        lines = Path(folder) / "over"
        lines.write_text("  sidecar:  [پاد A + پروکسی] ══ mTLS ══ [پاد B + پروکسی]\n  ambient:  پاد A → ztunnel سرور ══ mTLS ══ ztunnel سرور ← پاد B\n\n"
                         "  در هر دو روش از PERMISSIVE شروع می‌کنیم:\x1b[41G\x1b[48;2;48;48;48m ↓ Jump to bottom (ctrl+end) \x1b[0m\n\n")
        app.tmux("new-session", "-d", "-s", "over", "-x", "110", "-y", "30", "-c", "/", f"sleep 1; cat {lines}; sleep 300")
        over = browser.new_page(viewport={"width": 960, "height": 400})
        over.on("pageerror", lambda e: errors.append(str(e)))
        for result in over_text(over, app): check(*result)
        lines.write_text("  سرویس‌ها ──► collector ──► SigNoz    (همه)\n                       └──► Langfuse  (همه)  ◄── مشکل\n")
        app.tmux("respawn-pane", "-k", "-t", "=over:", f"clear; cat {lines}; sleep 300"); over.wait_for_timeout(1200)
        got = over.evaluate("""() => { const left = active.grid.getBoundingClientRect().left, y = active.texts.findIndex(t => t.includes('SigNoz'));
          return [['collector', 0], ['SigNoz', 0], ['└', 1], ['Langfuse', 1], ['◄', 1], ['مشکل', 1]].map(([word, n]) => { const w = document.createTreeWalker(active.rows[y + n], 4), r = document.createRange();
            for (let t; t = w.nextNode();) { const i = t.data.indexOf(word); if (i >= 0) { r.setStart(t, i); r.setEnd(t, i + word.length); return Math.round((r.getBoundingClientRect().left - left) / cell.w); } } }); }""")
        check("a drawing with branches keeps its columns", got[:5] == [14, 28, 23, 28, 45] and 48 <= got[5] <= 50, got)
        over.close(); app.tmux("kill-session", "-t", "=over")
        # A tab dragged to an end of the tabs scrolls them, so it can go to a place that was not visible.
        for n in range(6): app.tmux("new-session", "-d", "-s", f"many{n}", "-c", "/", "sleep 300")
        many = browser.new_page(viewport={"width": 700, "height": 520})
        many.on("pageerror", lambda e: errors.append(str(e)))
        got = many_tabs(many, app)
        check("a dragged tab scrolls the tabs at both ends", got[0] and got[1:] == [[1, 2, 3, 4, 5, 0], [0, 1, 2, 3, 4, 5], True], got)
        many.close()
        for n in range(6): app.tmux("kill-session", "-t", f"=many{n}"); app.tmux("new-session", "-d", "-s", f"many{n}", "-c", "/", "env PS1='$ ' sh")
        wide = browser.new_page(viewport={"width": 1800, "height": 700})
        wide.on("pageerror", lambda e: errors.append(str(e)))
        for result in side_by_side(wide, app): check(*result)
        wide.close()
        for n in range(6): app.tmux("kill-session", "-t", f"=many{n}")
        # The message box of Claude Code: its own selection, which can be deleted and replaced.
        fake = Path(__file__).with_name("fake_claude.py")
        app.tmux("new-session", "-d", "-s", "box", "-x", "100", "-y", "20", f"exec bash -c \"exec -a claude {sys.executable} {fake}\"")
        ctx = browser.new_context(viewport={"width": 1000, "height": 520})
        ctx.grant_permissions(["clipboard-read", "clipboard-write"], origin=app.origin)
        inbox = ctx.new_page()
        inbox.on("pageerror", lambda e: errors.append(str(e)))
        enter(inbox, app)
        inbox.click("#menu >> text=box")
        for _ in range(40):
            inbox.wait_for_timeout(200)
            if inbox.evaluate("!!active?.field()"): break
        main = "Meta" if inbox.evaluate("isMac") else "Control"
        def box(): return inbox.evaluate("[...active.fieldCells()].map(([,, c]) => c.isDim() ? '' : c.getChars() || ' ').join('').trimEnd()")
        def press(*keys):
            for k in keys: inbox.keyboard.press(k); inbox.wait_for_timeout(350)
        def pull(a, b):
            g = inbox.evaluate("(() => { const g = active.grid.getBoundingClientRect(), f = active.field(); return [g.left + (f.left + 2.5) * cell.w, g.top + (f.top + .5) * cell.h, cell.w]; })()")
            inbox.mouse.move(g[0] + a * g[2], g[1]); inbox.mouse.down()
            inbox.mouse.move(g[0] + b * g[2], g[1], steps=4); inbox.mouse.up(); inbox.wait_for_timeout(500)
        inbox.keyboard.type("hello brave world"); inbox.wait_for_timeout(300)
        pull(6, 10)
        got = [inbox.evaluate("active.fieldText()"), inbox.evaluate("navigator.clipboard.readText()")]
        press("Backspace"); got.append(box())
        check("the message box: a selection is copied and can be deleted", got == ["brave", "brave", "hello  world"], got)
        pull(0, 4); inbox.keyboard.type("bye"); inbox.wait_for_timeout(300); got = [box()]
        press(main + "+a"); got.append(inbox.evaluate("active.fieldText()")); inbox.keyboard.type("new"); inbox.wait_for_timeout(600); got.append(box())
        press(main + "+a", main + "+x"); inbox.wait_for_timeout(300); got += [box(), inbox.evaluate("navigator.clipboard.readText()")]
        press(main + "+a", "Backspace"); inbox.keyboard.type("ok"); inbox.wait_for_timeout(300); got.append(box())
        check("the message box: typing replaces, select all and cut", got == ["bye  world", "bye  world", "new", "", "new", "ok"], got)
        # A click in the empty space after Persian text goes to its end, also after spaces.
        ends = []
        for text in ("سلام خوبی", "سلام خوبی   ", "سلام tmux", "تست --long"):
            press(main + "+a", "Backspace"); inbox.keyboard.type(text); inbox.wait_for_timeout(300)
            left = inbox.evaluate("""() => { const f = active.field(), r = document.createRange(), row = active.rows[f.top]; let least = 1e9;
              for (const m of row.map) { if (m.x < f.left + 2) continue; r.setStart(m.node, m.at); r.setEnd(m.node, m.at + m.len); const q = r.getBoundingClientRect(); if (q.width) least = Math.min(least, q.left); }
              return [least, row.getBoundingClientRect().top + 8, active.grid.getBoundingClientRect().left]; }""")
            for x in (left[0] - 150, left[0] - 3, left[2] + 5, *([left[0] + 1] if text.strip().endswith("ی") else [])):
                inbox.mouse.click(left[0] + 30, left[1]); inbox.wait_for_timeout(550)
                before = inbox.evaluate("active.term.buffer.active.cursorX")
                inbox.mouse.click(x, left[1]); inbox.wait_for_timeout(550)
                ends.append((text, before < len(text) + 2, inbox.evaluate("active.term.buffer.active.cursorX") - len(text) - 2))
        check("the message box: a click after the text goes to its end", all(b and at == 0 for _, b, at in ends), ends)
        inbox.keyboard.type("   "); press(main + "+a", "Backspace"); inbox.wait_for_timeout(300)
        check("the message box: select all takes the spaces at the end", inbox.evaluate("active.term.buffer.active.cursorX") == 2)
        inbox.keyboard.type("ok"); inbox.wait_for_timeout(300)
        g = inbox.locator(".screen:not(.hide) .grid").bounding_box()
        inbox.mouse.move(g["x"] + 5, g["y"] + 8); inbox.mouse.down(); inbox.mouse.move(g["x"] + 90, g["y"] + 8, steps=4); inbox.mouse.up(); inbox.wait_for_timeout(200)
        got = [inbox.evaluate("!!active.sel?.done"), inbox.evaluate("active.marked")]
        check("outside the message box, our own selection", got == [True, ""], got)
        # A drag that was given up must not stay on the screen, and Esc then must not reach the message.
        over = "const d = new DataTransfer(); d.items.add(new File(['x'], 'a.png', { type: 'image/png' })); document.body.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: d }));"
        sign = "document.querySelector('#screens').classList.contains('drop')"
        inbox.locator(".screen:not(.hide)").click(position={"x": 60, "y": 60})
        press(main + "+a", "Backspace"); inbox.keyboard.type("my draft"); inbox.wait_for_timeout(300)
        got = [inbox.evaluate(f"(() => {{ {over} return {sign}; }})()")]
        press("Escape"); got.append(inbox.evaluate(sign))
        inbox.evaluate(f"(() => {{ {over} }})()"); inbox.wait_for_timeout(1100); got.append(inbox.evaluate(sign))
        press("Escape"); got.append(box())
        check("a drag that was given up goes away and keeps the message", got == [True, False, False, "my draft"], got)
        press("Escape"); inbox.wait_for_timeout(1300)
        got = [box(), inbox.inner_text("#toast"), inbox.is_visible("#toast")]
        check("a cleared message: how to get it back", got == ["", "Message cleared. Press ↑ to get it back", True], got)
        ctx.close()
        app.tmux("kill-session", "-t", "=box")
        # search
        app.tmux("new-session", "-d", "-s", "find", "-c", "/", "env PS1='$ ' sh")
        find = browser.new_page(viewport={"width": 900, "height": 500})
        find.on("pageerror", lambda e: errors.append(str(e)))
        find.goto(app.origin); find.fill("#password", PASSWORD); find.click("#login button")
        find.click("#menu >> text=find"); find.wait_for_timeout(500)
        find.keyboard.type("clear; seq 200; echo 'یک خطای one'; seq 90; echo 'خطای two'; seq 80"); find.keyboard.press("Enter"); find.wait_for_timeout(600)
        find.keyboard.type("half"); find.click("#find"); find.keyboard.type("خطای"); find.wait_for_timeout(900)
        seen = lambda: find.evaluate("active.rows.map(r => r.textContent.trimEnd()).join('\\n')")
        count = lambda: find.inner_text("#find-count")
        got = [count().split()[0] == count().split()[-1], "خطای two" in seen()]
        total = int(count().split()[-1])
        shot(find, "search.png")
        find.keyboard.press("Enter"); find.wait_for_timeout(400); got += [count() == f"{total - 1} of {total}", "یک خطای one" in seen()]
        find.keyboard.press("Shift+Enter"); find.wait_for_timeout(400); got += [count() == f"{total} of {total}"]
        find.click("#find-older"); find.wait_for_timeout(400); got += [count() == f"{total - 1} of {total}"]
        check("search goes through the whole session", all(got), got)
        find.fill("#find-text", "no such"); find.wait_for_timeout(700); got = [count()]
        find.keyboard.press("Escape"); find.wait_for_timeout(500)
        got += [find.is_visible("#finder")]
        find.keyboard.type("-typed"); find.wait_for_timeout(400)
        check("Esc ends the search and typing goes on", got == ["Not found", False] and "$ half-typed" in seen(), [got, seen()[-80:]])
        find.close(); app.tmux("kill-session", "-t", "=find")
        page.keyboard.type(f"clear; cat {demo}")
        page.keyboard.press("Enter")
        page.wait_for_timeout(500)
        small = Path(folder) / "small"
        small.write_text("\x1b[36m❯\x1b[0m سلام! تست‌ها رو اجرا کن\n\n\x1b[32m●\x1b[0m همهٔ تست‌ها قبول شدن.\n  فقط فایل config.py عوض شده.\n\n"
                         "┌───────────┬─────────┬────────────┐\n│ نام       │ status  │ توضیح      │\n├───────────┼─────────┼────────────┤\n"
                         "│ سرور      │ \x1b[32mrunning\x1b[0m │ همه خوب    │\n│ پشتیبان   │ \x1b[31mstopped\x1b[0m │ خاموش شد   │\n└───────────┴─────────┴────────────┘\n\n"
                         "Plain English stays left to right.\nhttps://github.com/MortyTech/WebTerm\n\n")
        page.set_viewport_size({"width": 412, "height": 640})
        page.keyboard.type(f"clear; cat {small}")
        page.keyboard.press("Enter")
        page.wait_for_timeout(700)
        page.evaluate("document.querySelector('#keys').scrollLeft = 0; document.querySelector('#toast').hidden = true")
        shot(page, "phone.png")
        page.evaluate("setTheme('paper')")
        page.wait_for_timeout(300)
        shot(page, "phone-light.png")
        page.evaluate("setTheme('midnight')")
        page.tap("#more")
        page.tap("#look")
        page.tap("#themes >> text=Dracula")
        page.wait_for_timeout(200)
        check("menu and themes on a phone", page.evaluate("theme.id") == "dracula")
        r = page.evaluate("fetch('/static/manifest.webmanifest').then(r => r.json())")
        check("installable", all(page.evaluate("u => fetch(u).then(r => r.ok)", i["src"]) for i in r["icons"]))
        check("no page errors", not errors, errors)
    finally:
        browser.close()
        app.stop()
        app.tmux("kill-server")
sys.exit(len(failed))
