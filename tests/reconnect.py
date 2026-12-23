"""The line about a lost connection lies under the tabs, in the size of the status line of tmux: python3 tests/reconnect.py [chromium|firefox|webkit]"""
import sys, tempfile
from pathlib import Path
from playwright.sync_api import sync_playwright
from test_server import PASSWORD, App
eng = sys.argv[1] if len(sys.argv) > 1 else "chromium"
good = True
with tempfile.TemporaryDirectory() as d, sync_playwright() as p:
    app=App(Path(d)/"home"); app.cli("password",input=PASSWORD+"\n"); app.start(); app.tmux("-f","/dev/null","new-session","-d","-s","server","env PS1='$ ' sh")
    b=getattr(p,eng).launch(); g=b.new_context(viewport={"width":1000,"height":500}).new_page(); g.on("pageerror",lambda e:print("ERROR",e)); g.goto(app.origin); g.fill("#password",PASSWORD); g.click("#login button"); g.wait_for_timeout(500); g.click("#menu >> text=server"); g.wait_for_timeout(700)
    # where the note must be, as [left, top, right, bottom], and where it is
    LINE="""(() => { const n=active.rows[active.term.rows-1].getBoundingClientRect(), top=document.querySelector('header').getBoundingClientRect().bottom; return [n.left,top,n.left+active.term.cols*cell.w,top+n.height].map(x=>Math.round(x*10)/10); })()"""
    NOTE="""(() => { const n=document.querySelector('.note')?.getBoundingClientRect(); return n && [n.left,n.top,n.right,n.bottom].map(x=>Math.round(x*10)/10); })()"""
    TXT="active.rows.map(r=>r.textContent).filter(t=>t.includes('[server]')).length"
    print("connected: green lines",g.evaluate(TXT),"note",g.evaluate(NOTE)); app.stop(); g.wait_for_timeout(900)
    for n,(w,h,k) in enumerate([(1000,500,""),(1000,640,""),(700,380,""),(1100,560,"#bigger"),(1100,560,"#smaller")]):
        g.set_viewport_size({"width":w,"height":h}); 
        if k: g.click(k); g.click(k)
        g.wait_for_timeout(400); a,c=g.evaluate(LINE),g.evaluate(NOTE); ok = a == c; good &= ok; print("PASS" if ok else "FAIL",w,h,k,a,c,g.evaluate(TXT))
    b.close(); app.stop(); app.tmux("kill-server")
sys.exit(not good)
