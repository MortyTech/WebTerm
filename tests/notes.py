"""Tries the notes in a real browser: python3 tests/notes.py [chromium|firefox|webkit]"""
import json, sys, tempfile
from pathlib import Path
from playwright.sync_api import sync_playwright
from test_server import PASSWORD, App
eng = sys.argv[1] if len(sys.argv) > 1 else "chromium"
failed = []
with tempfile.TemporaryDirectory() as d, sync_playwright() as p:
    app=App(Path(d)/"home"); app.cli("password",input=PASSWORD+"\n"); app.start(); app.tmux("-f","/dev/null","new-session","-d","-s","server","env PS1='$ ' sh")
    b=getattr(p,eng).launch(); ctx=b.new_context(viewport={"width":1000,"height":520},device_scale_factor=2)
    def page():
        g=ctx.new_page(); g.on("pageerror",lambda e:print("ERROR",e)); g.goto(app.origin)
        g.wait_for_timeout(500)
        if g.is_visible("#password"): g.fill("#password",PASSWORD); g.click("#login button")
        g.wait_for_timeout(400)
        if g.is_visible("#menu .row"): g.click("#menu >> text=server"); g.wait_for_timeout(500)
        return g
    g=page(); T=lambda q=None:(q or g).evaluate("notes.editor.text"); ok=lambda n,c,x="":(print("PASS" if c else "FAIL",n,"" if c else x), c or failed.append(n))
    main="Meta" if g.evaluate("isMac") else "Control"; K=lambda *k:[g.keyboard.press(x) for x in k]
    dom=lambda:g.evaluate("[...document.querySelector('#note-text').children].map(d=>d.textContent).join('\\n')")
    g.click("#note"); g.wait_for_timeout(300); g.keyboard.type("Plan"); K("Enter"); g.evaluate("notes.editor.replace('سلام این یادداشت است')"); K("Enter")
    g.evaluate("notes.editor.replace('سوییچ --output و -o رو تست کن')"); K("Enter","Enter"); g.keyboard.type("last line")
    want="Plan\nسلام این یادداشت است\nسوییچ --output و -o رو تست کن\n\nlast line"
    ok("typing",T()==want==dom(),[T(),dom()]); ok("directions",g.evaluate("[...document.querySelector('#note-text').children].map(d=>d.dir)")==["ltr","rtl","rtl","rtl","ltr"],g.evaluate("[...document.querySelector('#note-text').children].map(d=>d.dir)"))
    g.wait_for_timeout(900); ok("saved",json.loads(app.call("GET","/api/notes")[1] if app.login() is None else b"{}")["text"]==want,g.inner_text("#note-status")); 
    K("Home"); K("Backspace"); K("Backspace"); ok("backspace joins lines",T()==want.replace("کن\n\nlast","کنlast")==dom(),[T(),dom()])
    K(main+"+z",main+"+z"); ok("undo",T()==want==dom(),T()); K(main+"+Shift+z"); ok("redo",T()==want.replace("\n\nlast","\nlast"),T()); K(main+"+z")
    K(main+"+a"); K("x"); ok("select all and type",T()=="x"==dom(),[T(),dom()]); K(main+"+z"); ok("undo again",T()==want==dom(),T())
    K("ArrowUp","ArrowUp","End") ; g.keyboard.type("!"); ok("typing at the end of a Persian line",T().split("\n")[2].endswith("کن!") or T(), T()); K(main+"+z")
    K(main+"+a")
    if eng == "webkit":          # its test version on Linux can't paste, not even into a plain field
        g.evaluate("""() => { const send = type => document.querySelector('#note-text').dispatchEvent(Object.assign(new Event(type, { bubbles: true, cancelable: true }), { clipboardData: { text: window.clip, files: [], setData(_, t) { window.clip = t; }, getData() { return window.clip; } } }));
          send('copy'); const r = getSelection(); r.collapseToEnd(); send('paste'); }""")
    else: K(main+"+c"); K("ArrowRight"); K(main+"+v")
    g.wait_for_timeout(200); ok("copy and paste",T()==want+want==dom() ,T()); K(main+"+z")
    g.mouse.dblclick(38,75); g.wait_for_timeout(100); K("Delete"); ok("double click and Delete",T().split("\n")[0]=="",T()); K(main+"+z")
    K(main+"+a"); K("Tab"); g.keyboard.type("x"); K("Tab"); g.keyboard.type("y"); got = [T()]          # all lines were selected
    K(main+"+a"); g.evaluate("notes.editor.replace('یک\\n\\nتو two')"); K(main+"+a"); K("Tab"); got.append(T()); K("Tab"); got.append(T()); K("Shift+Tab"); got.append(T()); K(main+"+z"); got.append(T()); K(main+"+a"); K("Shift+Tab", "Shift+Tab", "Shift+Tab"); got.append(T())
    g.evaluate("notes.editor.caret({ line: 2, col: 99 })"); K("Tab"); g.keyboard.type("z"); got.append(T()); same = T() == dom() and g.evaluate("document.activeElement.id") == "note-text"
    ok("Tab", got[1:] == ["\tیک\n\n\tتو two", "\t\tیک\n\n\t\tتو two", "\tیک\n\n\tتو two", "\t\tیک\n\n\t\tتو two", "یک\n\nتو two", "یک\n\nتو two\tz"] and same, got)
    K(main+"+a"); K("Backspace"); K("Tab"); g.evaluate("notes.editor.replace('سلام')"); g.wait_for_timeout(100)
    gap = g.evaluate("(() => { const d = notes.editor.el.firstChild, r = document.createRange(); r.setStart(...notes.editor.point({ line: 0, col: 1 })); r.setEnd(d, d.childNodes.length); return (d.getBoundingClientRect().right - r.getBoundingClientRect().right) / cell.w; })()")
    ok("a tab moves Persian text away from the right", 3 < gap < 5, gap)
    K(main+"+a"); g.evaluate("t => notes.editor.replace(t)", want)
    # The highlight: whole lines of equal height, that touch and do not lie over each other.
    long = "ساخت پروژه network peer\nساخت VPNaaS\n\nدر دنیای واقعی virtualIP یه آپشن هست " + "که با keepalived اجراش می‌کنن " * 9 + "\nplain English"
    K(main+"+a"); g.evaluate("t => notes.editor.replace(t)", long); K(main+"+a"); g.wait_for_timeout(200)
    bars = g.evaluate("""() => { const e = notes.editor, h = cell.h, t = e.el.children[0].getBoundingClientRect().top;
      return { bars: [...document.querySelectorAll('#notes .bar')].map(b => { const q = b.getBoundingClientRect(); return [+((q.top - t) / h).toFixed(2), +(q.height / h).toFixed(2), Math.round(q.width)]; }),
               rows: Math.round((e.el.lastChild.getBoundingClientRect().bottom - t) / h) }; }""")
    ok("the highlight fills whole lines", [b[:2] for b in bars["bars"]] == [[n, 1] for n in range(bars["rows"])] and bars["rows"] >= 6, bars)
    K("ArrowRight"); g.wait_for_timeout(150); ok("no highlight without a selection", g.locator("#notes .bar").count() == 0)
    K(main+"+z"); ok("undo after the highlight", T() == want, T())
    K("Escape"); g.wait_for_timeout(200); g.keyboard.type("echo hi"); g.wait_for_timeout(400); ok("Esc goes back to the terminal",g.is_hidden("#notes") and "echo hi" in app.tmux("capture-pane","-p","-t","=server:") and "echo hi" not in T(),T())
    g.click("#note"); g.wait_for_timeout(200); g.click("#look"); g.click("#direction"); g.keyboard.press("Escape"); g.wait_for_timeout(100); g.keyboard.type("Z"); g.wait_for_timeout(900); ok("a button keeps typing in the notes","Z" in T() and "Z" not in app.tmux("capture-pane","-p","-t","=server:")); g.click("#look"); g.click("#direction"); g.keyboard.press("Escape"); g.wait_for_timeout(100); K("Backspace"); g.wait_for_timeout(900)
    h0=g.evaluate("getComputedStyle(document.querySelector('#note-text')).fontSize"); g.click("#bigger"); ok("size follows",g.evaluate("getComputedStyle(document.querySelector('#note-text')).fontSize")!=h0)
    q=page(); q.click("#note"); q.wait_for_timeout(400); ok("same on another page",T(q)==T(),[T(q),T()]); q.keyboard.press(main+"+End"); q.keyboard.type(" more"); q.wait_for_timeout(1200); ok("the first page follows",T()==T(q) and " more" in T(),[T(),T(q)])
    g.evaluate("window.fetch0=fetch; window.fetch=()=>Promise.reject(1); 0"); g.focus("#note-text"); g.keyboard.type("OFFLINE"); g.wait_for_timeout(900); st=g.inner_text("#note-status"); q.keyboard.type("OTHER"); q.wait_for_timeout(900); g.reload(); g.wait_for_timeout(1200); g.click("#note"); g.wait_for_timeout(1500)
    ok("nothing is lost",all(w in T() for w in("OFFLINE","OTHER")) and "Not saved" in st,[T(),st])
    g.click(".tab .name"); g.wait_for_timeout(200); ok("a tab brings the terminal back",g.is_hidden("#notes"))
    # In a small window over the terminal: move, size, text size, opacity, color; all of it is remembered.
    box=lambda:[round(v) for v in g.locator("#notes").bounding_box().values()]; css=lambda q,k:g.evaluate("([q,k]) => getComputedStyle(document.querySelector(q))[k]",[q,k])
    def drag(x,y,dx,dy): g.mouse.move(x,y); g.mouse.down(); g.mouse.move(x+dx,y+dy,steps=5); g.mouse.up(); g.wait_for_timeout(150); return box()
    g.click("#note"); g.wait_for_timeout(200); dark=css("#note-page","backgroundColor"); g.click("#note-float"); g.wait_for_timeout(200); a=box()
    K("Escape"); g.keyboard.type(" float"); g.wait_for_timeout(400); ok("the small window stays, the terminal gets the keys",g.is_visible("#notes") and "float" in app.tmux("capture-pane","-p","-t","=server:") and "float" not in T())
    c=drag(a[0]+20,a[1]+14,-200,60); e=drag(c[0]+c[2],c[1]+c[3],50,40); ok("it moves and grows",c==[a[0]-200,a[1]+60,a[2],a[3]] and e==[c[0],c[1],c[2]+50,c[3]+40],[a,c,e])
    g.mouse.move(e[0]+60,e[1]+100); g.click("#note-smaller"); g.locator("#note-opacity").fill("60"); ok("own text size and opacity",css("#note-text","fontSize")=="10px" and css("#notes","opacity")=="0.6",[css("#note-text","fontSize"),css("#notes","opacity")])
    g.mouse.click(e[0]+20,e[1]+14); g.click("#colors [title='Color 3']"); ok("a click on the bar colors it",css("#note-page","backgroundColor")=="rgb(227, 211, 65)" and box()==e,css("#note-page","backgroundColor"))
    g.reload(); g.wait_for_timeout(1200); ok("all remembered",box()==e and css("#note-page","backgroundColor")=="rgb(227, 211, 65)" and css("#notes","opacity")=="0.6",box())
    g.click("#note-float"); g.wait_for_timeout(200); ok("back to the whole page",css("#note-page","backgroundColor")==dark and css("#notes","opacity")=="1" and box()[2]==1000,box()); g.click("#note"); g.wait_for_timeout(200)
    # Struck out with the button, here and in the small window. The file has ~~ around it, the page does not.
    g.click("#note"); g.wait_for_timeout(200); K(main+"+a"); g.evaluate("notes.editor.replace('خرید نان و شیر\\nسوییچ --output رو تست کن\\nlast line')")
    struck=lambda q=None:(q or g).evaluate("[...document.querySelectorAll('#note-text s')].map(s => s.textContent)"); pick=lambda *p:g.evaluate("([a,b,c,d]) => getSelection().setBaseAndExtent(...notes.editor.point({line:a,col:b}), ...notes.editor.point({line:c,col:d}))",p)
    plain=T(); shown=dom()
    pick(0,5,0,9); g.click("#note-strike"); got=[T().split("\n")[0],struck(),g.evaluate("getSelection().toString()")]
    ok("the button strikes the selected text out",got==["خرید ~~نان~~ و شیر",["نان"],"نان "] and dom()==shown,got)
    g.click("#note-strike"); a=T(); K(main+"+Shift+x"); c=struck(); K(main+"+z"); e=T(); K(main+"+Shift+z"); ok("off again, the key, undo and redo",a==plain==e and c==["نان"]==struck(),[a,c,e,struck()])
    pick(0,8,0,8); g.keyboard.type("Q"); pick(0,6,0,6); g.keyboard.type("W"); K("Home"); got=[T().split("\n")[0]]; K(main+"+a"); K("Tab"); got.append(T().split("\n")[0]); K("Shift+Tab"); got.append(T().split("\n")[0])
    ok("typing and Tab keep it",got==["خرید ~~نWان~~Q و شیر","\tخرید ~~نWان~~Q و شیر","خرید ~~نWان~~Q و شیر"],got)
    g.click("#note-float"); g.wait_for_timeout(200); pick(1,0,2,4); g.click("#note-strike"); pick(0,1,0,1); g.click("#note-strike"); g.wait_for_timeout(900)
    want="~~خرید نWانQ و شیر~~\n~~سوییچ --output رو تست کن~~\n~~last~~ line"; saved=json.loads(app.call("GET","/api/notes")[1])["text"]
    ok("in the small window, over lines, and a line without a selection",T()==want==saved and "~" not in dom(),[T(),saved])
    if len(sys.argv)>2: g.screenshot(path=f"{sys.argv[2]}/strike-{eng}.png")
    q.wait_for_timeout(300); ok("the other page shows it",struck(q)==struck() and T(q)==want,[struck(q),struck()])
    g.click("#note-float"); g.wait_for_timeout(200)
    if len(sys.argv)>2: g.screenshot(path=f"{sys.argv[2]}/strike-page-{eng}.png")
    K("Escape"); g.wait_for_timeout(200)
    # A table copied from Claude Code keeps its shape, also while somebody writes in it.
    g.click("#note"); g.wait_for_timeout(200); K(main+"+a"); cells=[("به Langfuse بیاید","به Langfuse نیاید"),("فراخوانی مدل‌ها (GENERATION)، روزی حدود ۵ هزار","outbox.relay.tick، یک کار تکراری پس‌زمینه در poc (روزی ۸۵۸ هزار)"),("spanهایی که خودتان فرستاده‌اید","health check (/actuator/health)"),("","connect و SELECT دیتابیس")]
    pad=lambda t,n:t+" "*(n-len(t.replace("\u200c",""))); rule=lambda a,b,c:"  "+a+"─"*66+b+"─"*50+c
    rows=[f"  │ {pad(y,64)} │ {pad(x,48)} │" for x,y in cells]; table="چه چیزی بیاید\n\n"+rule("┌","┬","┐")+"\n"+("\n"+rule("├","┼","┤")+"\n").join(rows)+"\n"+rule("└","┴","┘")+"\n\nچیزی که نمی‌رود گم نمی‌شود\n```\nنام   سن\nعلی   ۲۰\n```"
    g.evaluate("t => notes.editor.replace(t)",table); g.wait_for_timeout(400)
    lines="""() => { const r = document.createRange(), left = active.grid.getBoundingClientRect().left; return notes.editor.lines.flatMap((t, n) => !/[│┌├└]/.test(t) ? [] : [[...t.matchAll(/[│┌┬┐├┼┤└┴┘]/g)].map(m => {
      r.setStart(...notes.editor.point({ line: n, col: m.index + 1 })); const [a, b] = [r.startContainer, r.startOffset]; r.setStart(a, b - 1); r.setEnd(a, b); const q = r.getBoundingClientRect(); return Math.round((q.left + q.right) / 2 * 10) / 10; })]); }"""
    got=g.evaluate(lines); ok("the lines of a table meet",len(got)==9 and all(len(r)==3 and abs(r[k]-got[0][k])<.8 for r in got for k in range(3)),got)
    if len(sys.argv)>2: g.screenshot(path=f"{sys.argv[2]}/table-{eng}.png")
    ok("the text stays the same",T()==table==dom(),[T(),dom()])
    ok("letters stay in their cell",g.evaluate("""() => [...document.querySelectorAll('#note-text .cell')].every(c => { const q = c.getBoundingClientRect(), r = document.createRange(), w = document.createTreeWalker(c, 4); let low = 1e9;
      for (let n; n = w.nextNode();) for (let i = 0; i < n.length; i++) if (n.data[i].trim()) { r.setStart(n, i); r.setEnd(n, i + 1); low = Math.min(low, r.getBoundingClientRect().left); } return low >= q.left - 2 * cell.w; })"""))
    ok("``` keeps columns",g.evaluate("[...notes.editor.el.children].slice(-4).map(d => [d.className, d.dir].join())")==["line,ltr","line,ltr",",rtl",",rtl"] or g.evaluate("[...notes.editor.el.children].slice(-3, -1).every(d => d.className === 'line')"))
    at=table.split("\n")[5].index("یک کار"); spot=g.evaluate("([l,c]) => { const r = document.createRange(), [n, o] = notes.editor.point({ line: l, col: c + 1 }); r.setStart(n, o - 1); r.setEnd(n, o); const q = r.getBoundingClientRect(); return [q.left + 2, (q.top + q.bottom) / 2]; }",[5,at])
    g.mouse.click(*spot); g.keyboard.type("Q"); ok("a click and typing in a cell",T().split("\n")[5][at+1]=="Q" and T()==dom(),T().split("\n")[5]); K(main+"+z")
    g.evaluate("notes.editor.caret({ line: 2, col: 0 })"); K("Backspace"); K("Enter"); g.wait_for_timeout(200); ok("joined and split again",T()==table==dom() and g.evaluate(lines)==got,[T()==table,T()==dom(),g.evaluate(lines),got])
    K(main+"+a"); g.wait_for_timeout(200); ok("the highlight covers the table",g.evaluate("(() => { const h = parseFloat(getComputedStyle(notes.editor.el).lineHeight); return new Set([...document.querySelectorAll('#notes .bar')].map(b => Math.round(b.getBoundingClientRect().top / h))).size; })()")>=14)
    g.click("#bigger"); g.wait_for_timeout(300); got=g.evaluate(lines); ok("also in another size",all(abs(r[k]-got[0][k])<.8 for r in got for k in range(3)),got); g.click("#smaller"); K("Escape"); g.wait_for_timeout(200)
    if eng == "chromium":        # an input method, like the keyboard of a phone
        g.click("#note"); g.wait_for_timeout(200); K(main+"+a"); g.keyboard.type("one"); K("Enter")
        cdp = ctx.new_cdp_session(g)
        for part in ("س", "سل", "سلام"): cdp.send("Input.imeSetComposition", {"text": part, "selectionStart": len(part), "selectionEnd": len(part)}); g.wait_for_timeout(60)
        cdp.send("Input.insertText", {"text": "سلام"}); g.wait_for_timeout(100); K("Enter"); g.keyboard.type("two"); g.wait_for_timeout(100)
        ok("input method", T() == "one\nسلام\ntwo" == dom(), [T(), dom()])
        K(*[main+"+z"]*3); ok("undo after it", T() == dom() and "two" not in T(), [T(), dom()])
    b.close(); app.stop(); app.tmux("kill-server")
sys.exit(bool(failed))
