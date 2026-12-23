"""On a Mac, the keys that move windows must not be taken: python3 tests/mac_keys.py [chromium|firefox|webkit]"""
import sys, tempfile
from pathlib import Path
from playwright.sync_api import sync_playwright
from test_server import PASSWORD, App
eng = sys.argv[1] if len(sys.argv) > 1 else "chromium"
with tempfile.TemporaryDirectory() as d, sync_playwright() as p:
    app=App(Path(d)/"home"); app.cli("password",input=PASSWORD+"\n"); app.start(); app.tmux("-f","/dev/null","new-session","-d","-s","server","cat -v")
    b=getattr(p,eng).launch(); c=b.new_context(); c.add_init_script("Object.defineProperty(navigator,'platform',{get:()=>'MacIntel'})"); g=c.new_page(); g.goto(app.origin); g.fill("#password",PASSWORD); g.click("#login button"); g.wait_for_timeout(500); g.click("#menu >> text=server"); g.wait_for_timeout(600)
    r=g.evaluate("""() => { const out=[isMac], fn=new KeyboardEvent('keydown',{modifierFn:true}).getModifierState('Fn');      // Firefox does not tell about Fn
      const run=(where,el)=>{ for (const [m,o] of [['Ctrl',{ctrlKey:true}],['Ctrl+Shift',{ctrlKey:true,shiftKey:true}],['Ctrl+Opt',{ctrlKey:true,altKey:true}],['Ctrl+Opt+Shift',{ctrlKey:true,altKey:true,shiftKey:true}]]) { const got=[]; for (const [k,n,modifierFn=0] of [['Home',36],['End',35],['PageUp',33],['PageDown',34],['ArrowLeft',37,1],['ArrowRight',39,1],['f',70,1],['c',67,1],['r',82,1]]) { if (modifierFn && !fn) continue; const e=new KeyboardEvent('keydown',{key:k,code:k.length>1?k:'Key'+k.toUpperCase(),modifierFn:!!modifierFn,keyCode:n,which:n,bubbles:true,cancelable:true,...o}); el.dispatchEvent(e); if(e.defaultPrevented) got.push(k); } out.push(where+' '+m+' taken: '+(got.join(' ')||'none')); } };
      active.term.focus(); run('terminal',active.term.textarea); active.term.textarea.blur(); run('page',document.body); return out; }""")
    g.wait_for_timeout(300); g.click("#note"); g.wait_for_timeout(300)
    typed = app.tmux("capture-pane", "-p", "-t", "=server:").strip()
    b.close(); app.stop(); app.tmux("kill-server")
good = r[0] is True and len(r) == 9 and all(x.endswith("none") for x in r[1:]) and not typed
print("PASS" if good else "FAIL", "window keys on a Mac", "" if good else [r, typed])
sys.exit(not good)
