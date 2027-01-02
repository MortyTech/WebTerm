"use strict";
const $ = id => document.getElementById(id);
const store = {
  get(k, d) { try { return JSON.parse(localStorage[k]) ?? d; } catch { return d; } },
  set(k, v) { localStorage[k] = JSON.stringify(v); },
};
let theme = THEMES[0];
let fontSize = store.get("size", 14), autoRtl = store.get("auto", true);
// In Safari a font sees no letters over a space when that is wider or kept as it is (white-space: pre).
const SAFARI = navigator.vendor.startsWith("Apple");
let checking = store.get("check", false);      // Persian mistakes get a color in the message box of Claude Code
let cell = { w: 8, h: 18 };
let tabs = [], active = null, sessions = [];
const WHOLE = { x: 0, y: 0, w: 1, h: 1 }, LEAST = { w: 160, h: 100 };      // of the page; and pixels

const hex = n => "#" + n.toString(16).padStart(6, "0");
function palette(n) {
  if (n < 16) return theme.ansi[n];
  if (n > 231) { const v = 8 + (n - 232) * 10; return toHex([v, v, v]); }
  n -= 16;
  const v = x => x ? 55 + x * 40 : 0;
  return toHex([v(n / 36 | 0), v((n / 6 | 0) % 6), v(n % 6)]);
}

async function api(path, body) {
  const r = await fetch(path, body && { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = await r.json().catch(() => ({}));
  if (r.status === 401 && path !== "/api/login") showLogin();
  if (!r.ok) throw new Error(data.error || "Request failed");
  return data;
}

let boxScale = 1;     // when the font has no box drawing characters, another font draws them in a different width
const unusual = c => (boxScale === 1 ? /[^\x20-\x7e\u2500-\u259f]/ : /[^\x20-\x7e]/).test(c);
function measure() {
  const p = document.createElement("span");
  p.id = "probe"; p.style.fontSize = fontSize + "px"; p.textContent = "0".repeat(100);
  document.body.append(p);
  // Extra line height: Persian letters and dots need more room than Latin.
  cell = { w: p.getBoundingClientRect().width / 100, h: Math.round(fontSize * 1.5) };
  p.textContent = "─".repeat(100);
  boxScale = cell.w * 100 / p.getBoundingClientRect().width;
  if (Math.abs(boxScale - 1) < 0.01) boxScale = 1;
  p.remove();
}

// xterm.js draws nothing here, but answers programs that ask for the background color.
const engineTheme = () => ({ background: theme.bg, foreground: theme.fg });

function setTheme(id) {
  theme = THEMES.find(t => t.id === id) || THEMES[0];
  const root = document.documentElement, page = pageColors(theme);
  for (const [k, v] of Object.entries(page)) root.style.setProperty(k, v);
  root.style.setProperty("--busy", readable(palette(174), page["--tab-on"], 3));       // the color of Claude Code's own star
  root.style.setProperty("--select", theme.light ? "#b3d7ff" : "#38577e");
  root.style.setProperty("--select-blend", theme.light ? "darken" : "lighten");     // the text keeps its color
  root.style.colorScheme = theme.light ? "light" : "dark";
  document.querySelector("meta[name=theme-color]").content = page["--bar"];
  for (const t of tabs) { t.term.options.theme = engineTheme(); t.keys = []; t.schedule(); }
  drawThemes();
}
function drawThemes() {
  const group = (title, light) => {
    const h = document.createElement("h2");
    h.textContent = title;
    return [h, ...THEMES.filter(t => !!t.light === light).map(t => {
      const b = document.createElement("button"), s = document.createElement("span");
      b.type = "button"; b.setAttribute("role", "menuitemradio"); b.setAttribute("aria-checked", t === theme);
      s.className = "swatch"; s.style.background = t.bg; s.style.color = t.fg; s.append("A");
      for (const n of [1, 2, 4]) { const i = document.createElement("i"); i.style.background = readable(t.ansi[n], t.bg, t.min); s.append(i); }
      b.append(s, t.name);
      b.onclick = () => { store.set("theme", t.id); setTheme(t.id); };
      return b;
    })];
  };
  $("themes").replaceChildren(...group("Dark themes", false), ...group("Light themes", true));
}

const touch = matchMedia("(pointer:coarse)").matches;
// Letters as a person sees them: one backspace deletes one of these.
const letters = s => typeof Intl.Segmenter === "function" ? Array.from(new Intl.Segmenter().segment(s), x => x.segment) : [...s];
const PAD = "  ";     // so that a phone keyboard always has something to delete

class Tab {
  constructor(id, name, created, place = active?.place || WHOLE) {
    this.place = place; this.shown = false;
    this.id = id; this.created = created; this.name = name; this.rows = []; this.keys = []; this.wheel = 0;
    this.el = document.createElement("section");
    this.el.className = "screen hide";
    this.el.innerHTML = '<div class="engine"></div><div class="grid"></div>';
    this.grid = this.el.querySelector(".grid");
    this.cursor = document.createElement("div");
    this.cursor.className = "cursor";
    this.grid.append(this.cursor);
    $("screens").append(this.el);
    this.term = new Terminal({ theme: engineTheme(), scrollback: 0, allowProposedApi: true, macOptionIsMeta: false });
    this.term.open(this.el.querySelector(".engine"));
    // While the notes are open, nothing may type into the terminal behind them.
    const focus = this.term.focus.bind(this.term);
    this.term.focus = () => noting ? $("note-text").focus() : focus();
    this.term.attachCustomKeyEventHandler(e => this.onKey(e));
    this.term.onData(d => this.typed(withCtrl(d)));
    this.term.onBinary(d => this.sendBytes(Uint8Array.from(d, c => c.charCodeAt(0))));
    this.term.onRender(() => this.schedule());
    this.term.onWriteParsed(() => this.schedule());
    this.term.textarea.addEventListener("focus", () => this.el.classList.add("live"));
    this.term.textarea.addEventListener("blur", () => this.el.classList.remove("live"));
    this.el.addEventListener("mousedown", e => { this.down = e.button === 0 && { x: e.clientX, y: e.clientY }; });
    this.el.addEventListener("mouseup", e => this.onMouseUp(e));
    this.el.addEventListener("mousemove", e => {
      const url = this.linkAt(e);
      this.el.classList.toggle("link", !!url);
      this.grid.title = url ? (isMac ? "Cmd" : "Ctrl") + "+click to open" : "";
    });
    this.el.addEventListener("wheel", e => this.onWheel(e), { passive: false });
    // The rest of a touch goes to the element it started on, even when a redraw has removed
    // that element from the page. So listen there, not on the screen.
    const more = e => { if (e.target === e.currentTarget) this.onTouch(e); };
    this.el.addEventListener("touchstart", e => {
      for (const type of ["touchmove", "touchend", "touchcancel"]) e.target.addEventListener(type, more, { passive: false });
      this.onTouch(e);
    }, { passive: true });
    if (touch) this.phoneTyping();
    this.fit(); this.connect();
  }
  connect() {
    // Not shown yet: connect with the last good size, for the alerts. Without one, fit() connects later.
    if (!this.sized) {
      const last = store.get("grid", null);
      if (!last) { this.waiting = true; return; }
      this.term.resize(...last);
    }
    const { cols, rows } = this.term;
    const ws = this.ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws?id=${encodeURIComponent(this.id)}&cols=${cols}&rows=${rows}`);
    ws.binaryType = "arraybuffer";
    ws.onopen = () => { this.retry = 500; this.note(""); this.term.reset(); this.size(); };
    ws.onmessage = e => {
      if (typeof e.data !== "string") return this.term.write(new Uint8Array(e.data));
      const m = JSON.parse(e.data);
      if (m.t === "tmux") useTmuxWidths(this.term, this.tmux = m.version);
      if (m.t === "found") onFound(this, m);
      if (m.t === "copied") this.fieldCopied?.(m.text);
      if (m.t === "states") onStates(m.states);
      if (m.t === "notes" && notes.version && m.version !== notes.version) notes.load().catch(() => {});
      if (m.t === "usage") { usage = m.usage; drawUsage(); }
    };
    ws.onclose = async e => {
      if (this === finding) showFind(false);
      if (this.closed || ws !== this.ws) return;
      if (e.code === 4000) {
        await refresh();
        if (!sessions.some(s => s.id === this.id && s.created === this.created)) return this.close();
        return this.note("Detached. Press any key here to attach again.", true);
      }
      this.note("Connection lost. Reconnecting…");
      this.timer = setTimeout(() => refresh().then(() => this.connect(), () => this.connect()), this.retry = Math.min((this.retry || 500) * 2, 10000));
    };
  }
  note(text, detached = false) {
    this.detached = detached;
    this.el.querySelector(".note")?.remove();
    if (!text) return;
    const n = document.createElement("div");
    n.className = "note"; n.setAttribute("role", "status"); n.textContent = text;
    this.grid.append(n); this.placeNote();
  }
  // Right under the bar with the tabs, as large as the status line of tmux.
  placeNote() {
    const n = this.grid.querySelector(".note");
    if (n) n.style.width = this.term.cols * cell.w + "px";
  }
  open() { return this.ws?.readyState === 1; }
  sendBytes(b) {
    if (this.detached) { this.note(""); return this.connect(); }
    if (this.open()) this.ws.send(b);
  }
  send(m) { if (this.open()) this.ws.send(JSON.stringify(m)); return this.open(); }
  // Keys that xterm.js does not send the way Claude Code and shells expect.
  arrow(name, word) {
    // On a right-to-left line the left arrow moves forward, as it looks.
    const side = /Left|Right/.test(name), forward = (name === "ArrowRight") !== this.onRtlLine();
    if (side && word) return forward ? "\x1bf" : "\x1bb";
    const letter = side ? (forward ? "C" : "D") : name === "ArrowUp" ? "A" : "B";
    return (this.term.modes.applicationCursorKeysMode ? "\x1bO" : "\x1b[") + letter;
  }
  // Phone keyboards change a text field instead of sending keys, and hold a word back
  // until it is finished. Send every change of the field at once instead.
  phoneTyping() {
    const field = this.term.textarea, engine = this.el.querySelector(".engine");
    let before = PAD, composing = false;
    const reset = () => { composing = false; field.value = before = PAD; field.setSelectionRange(PAD.length, PAD.length); };
    const changed = () => {
      const now = field.value, a = letters(before), b = letters(now);
      let same = 0;
      while (same < a.length && same < b.length && a[same] === b[same]) same++;
      const gone = now.startsWith(before) ? 0 : a.length - same;
      const added = gone || !now.startsWith(before) ? b.slice(same).join("") : now.slice(before.length);
      before = now;
      const ctrl = ctrlOn;
      if (gone) this.sendBytes(new Uint8Array(gone).fill(127));
      if (added === "\n") { this.term.input("\r"); return reset(); }
      if (added.includes("\n")) { this.term.paste(added); return reset(); }
      if (added) this.term.input(added);
      if (ctrl && added || !composing && now.length < PAD.length) reset();
    };
    for (const type of ["compositionstart", "compositionupdate", "compositionend", "input"]) {
      engine.addEventListener(type, e => {      // before xterm.js sees it
        e.stopPropagation();
        if (type === "compositionstart") composing = true;
        if (type === "compositionend") composing = false;
        if (type === "input" || type === "compositionend") changed();
      }, true);
    }
    field.addEventListener("focus", reset);
    this.keyDone = () => setTimeout(() => { if (!composing) reset(); });
  }
  openKeyboard() {
    const field = this.term.textarea;
    // A field that already has the focus does not open the keyboard again.
    if (document.activeElement === field) field.blur();
    field.focus({ preventScroll: true });
    navigator.virtualKeyboard?.show();
  }
  onKey(e) {
    // Anything that also writes in the field is sent from there, see phoneTyping.
    if (touch && (e.keyCode === 229 || e.isComposing || e.key.length === 1 && !e.ctrlKey && !e.altKey && !e.metaKey)) return false;
    if (e.type === "keydown") this.keyDone?.();
    const main = (isMac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey) && !e.altKey && !e.shiftKey;
    if (main && /^Key[ACX]$/.test(e.code) && this.fieldKey(e)) { e.preventDefault(); return false; }
    let seq = "";
    if (e.key === "Enter" && e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey) seq = "\x1b\r";
    else if (/^Arrow(Left|Right)$/.test(e.key) && !e.shiftKey && !e.ctrlKey && !e.metaKey) {
      if (!e.altKey && !this.onRtlLine()) return true;
      seq = this.arrow(e.key, e.altKey);
    }
    if (!seq) return true;
    e.preventDefault();
    if (e.type === "keydown") this.term.input(seq);
    return false;
  }
  // The message box of Claude Code. In it the mouse belongs to Claude Code, whose own selection can
  // be deleted, not only copied. This finds the rows between the two lines around the cursor.
  field() {
    const buf = this.term.buffer.active, y = buf.cursorY, lines = this.texts || [];
    if (!this.state || this.detached || this.term.modes.mouseTrackingMode !== "any") return null;
    const edge = n => /─{10}/.test(lines[n]) ? lines[n].indexOf("───") : -1;      // also "─── ↑ 19 more ─────"
    let top = y, end = y;
    while (top >= 0 && edge(top) < 0) top--;
    while (end < lines.length && edge(end) < 0) end++;
    const left = edge(top);
    if (top < 0 || top === y || end >= lines.length || edge(end) !== left) return null;
    return { left, top: top + 1, end: end - 1 };
  }
  // Goes through the letters of the box: [row, column, cell].
  *fieldCells() {
    const f = this.field(), buf = this.term.buffer.active;
    for (let y = f?.top; f && y <= f.end; y++) {
      const line = buf.getLine(buf.viewportY + y);
      for (let x = f.left + 2; line && x < this.term.cols; x++) if (line.getCell(x)?.getWidth()) yield [y, x, line.getCell(x)];
    }
  }
  // The text in the box, without the grey example of an empty one.
  draft() { return [...this.fieldCells()].filter(([, , c]) => !c.isDim()).map(([, , c]) => c.getChars()).join("").trim(); }
  // The part that Claude Code shows as selected.
  fieldText() {
    const rows = [];
    for (const [y, , c] of this.fieldCells()) if (!c.isBgDefault() && !c.isInverse()) rows[y] = (rows[y] || "") + (c.getChars() || " ");
    return rows.filter(r => r !== undefined).join("\n").trimEnd();
  }
  mouse(events, copy) { this.send({ t: "mouse", events, copy: !!copy }); }
  // Claude Code copies what it selects. The server tells what that was; without an answer, read it from the screen.
  fieldCopy() {
    return new Promise(done => {
      const end = text => { clearTimeout(timer); this.fieldCopied = null; done(this.copyText = text || this.fieldText()); };
      const timer = setTimeout(end, 1200);
      this.fieldCopied = end;
    });
  }
  fieldPoint(e, f) {
    const g = this.grid.getBoundingClientRect(), row = Math.min(Math.max(Math.floor((e.clientY - g.top) / cell.h), f.top), f.end);
    let col = Math.floor((e.clientX - g.left) / cell.w);
    // Right-to-left letters are not drawn in their own columns: take the one under the mouse, or the nearest.
    // In the empty space after them, and on the outer half of the last one, the cursor goes to the end of the
    // line: Claude Code knows where that is, also after spaces.
    if (this.rows[row]?.lines?.length) {
      const range = document.createRange();
      let best = Infinity, end = Infinity;
      for (const m of this.rows[row].map) {
        if (m.x < f.left + 2) continue;       // the ❯ in front
        range.setStart(m.node, m.at); range.setEnd(m.node, m.at + m.len);
        const q = range.getBoundingClientRect(), far = Math.max(q.left - e.clientX, e.clientX - q.right, 0);
        if (q.width && far < best) { best = far; col = m.x; }
        if (q.width && q.left < end) end = q.left + (m === this.rows[row].map.at(-1) ? q.width / 2 : 0);
      }
      if (e.clientX < end) col = this.term.cols - 1;
    }
    return [Math.min(Math.max(col, f.left), this.term.cols - 1), row];
  }
  fieldDown(e) {
    const f = this.field(), at = f && this.cellAt(e);
    if (!at || at.row < f.top || at.row > f.end || at.col < f.left) return false;
    this.unselect(); getSelection().removeAllRanges(); this.term.focus();
    const from = this.fieldPoint(e, f);
    this.marked = ""; this.fieldDrag = { f, last: from, clicks: e.detail, moved: false };
    this.mouse([[0, ...from]]);
    return true;
  }
  fieldMove(e, up) {
    const d = this.fieldDrag, at = this.fieldPoint(e, d.f), events = [];
    if (at.join() !== d.last.join()) { d.last = at; d.moved = d.waiting = true; }
    const flush = () => { clearTimeout(d.timer); d.timer = 0; if (d.waiting) events.push([32, ...d.last]); d.waiting = false; };
    if (!up) { d.timer ||= setTimeout(() => { flush(); if (events.length) this.mouse(events); }, 30); return; }
    flush(); events.push([0, ...d.last, 1]);
    this.fieldDrag = null;
    const copy = d.moved || d.clicks > 1;
    if (copy) { this.marked = "part"; writeClipboard(this.fieldCopy()); }
    this.mouse(events, copy);
  }
  // Selects all of the box. Gives the text, once Claude Code has copied it.
  selectField() {
    const f = this.field(), last = [this.term.cols - 1, f.end];      // past the end: also takes spaces there
    this.unselect(); this.marked = "all";
    const text = this.fieldCopy();
    this.mouse([[0, f.left + 2, f.top], [32, f.left + 3, f.top], [32, ...last], [0, ...last, 1]], true);
    return text;
  }
  // A click after the end of the text.
  unselectField() {
    const f = this.field();
    this.marked = "";
    if (f) this.mouse([[0, this.term.cols - 1, f.end], [0, this.term.cols - 1, f.end, 1]]);
  }
  // Select all, copy and cut, as in any text field.
  fieldKey(e) {
    const all = e.code === "KeyA";
    if (!all && !(this.marked && this.fieldText())) return false;
    if (all) {
      const cells = [...this.fieldCells()].filter(([, , c]) => c.getChars().trim());
      if (!this.field()) return false;
      if (e.type !== "keydown" || e.repeat || this.marked === "all" && this.fieldText()) return true;
      if (!cells.length || cells.at(-1)[2].isDim()) return true;      // only the grey example
      this.selectField();
      return true;
    }
    if (e.type !== "keydown" || e.repeat) return true;
    writeClipboard(Promise.resolve(this.copyText || this.fieldText()));
    if (e.code === "KeyX") this.typed("\x7f");
    return true;
  }
  // Typing replaces the selected text: Claude Code itself would write next to it.
  typed(d) {
    const bytes = new TextEncoder().encode(d);
    // Esc twice, or Ctrl+C, empties the message box. Claude Code keeps the text: say how to get it back.
    if ((d === "\x1b" || d === "\x03") && this.draft()) setTimeout(() => {
      if (this === active && this.field() && !this.draft()) toast("Message cleared. Press ↑ to get it back");
    }, 1000);      // tmux holds an Esc back for half a second
    if (!this.marked || /^\x1b\[[IO<?]/.test(d)) return this.sendBytes(bytes);
    const all = this.marked === "all", lit = this.fieldText(), erase = d === "\x7f" || d === "\b" || d === "\x1b[3~";
    this.marked = "";
    if (lit && (erase || /^(\x1b\[200~|[^\x00-\x1f\x7f])/.test(d))) {
      if (all) this.send({ t: "clear" }); else this.sendBytes(new Uint8Array([127]));
      if (erase) return;
    }
    this.sendBytes(bytes);
  }
  onRtlLine() {
    const { cursorX: x, cursorY: y } = this.term.buffer.active;
    return !!this.rows[y]?.lines?.some(([from, to]) => x >= from && x <= to);
  }
  size() { this.send({ t: "size", cols: this.term.cols, rows: this.term.rows }); }
  // The part of the page that it has, in whole pixels, so that lines stay sharp.
  put() {
    const { x, y, w, h } = this.place, { clientWidth: W, clientHeight: H } = $("screens"), s = this.el.style;
    const left = Math.round(x * W), top = Math.round(y * H);
    s.left = left + "px"; s.top = top + "px";
    s.width = Math.round((x + w) * W) - left + "px"; s.height = Math.round((y + h) * H) - top + "px";
  }
  fit() {
    this.put();
    // A page that is not shown can have no size at all. tmux would shrink the session to it on every device.
    if (!this.el.clientWidth || !this.el.clientHeight || !(cell.w > 0 && cell.h > 0)) return;
    this.sized = true;
    this.grid.style.fontSize = fontSize + "px";
    this.grid.style.setProperty("--h", cell.h + "px");
    const cols = Math.max(20, Math.floor((this.el.clientWidth - 16) / cell.w));
    const rows = Math.max(5, Math.floor((this.el.clientHeight - 12) / cell.h));
    store.set("grid", [cols, rows]);
    if (cols !== this.term.cols) this.unselect();
    if (cols !== this.term.cols || rows !== this.term.rows) { this.term.resize(cols, rows); this.size(); }
    this.placeNote();
    this.keys = []; this.schedule();
    if (this.waiting) { this.waiting = false; this.connect(); }
  }
  // Dragging selects text; a plain click goes to the program (Claude Code's buttons).
  onMouseUp(e) {
    const down = this.down;
    this.down = null;
    if (this.sel || !getSelection().isCollapsed) return;
    if (down && linkKey(e)) {
      const url = this.linkAt(e);
      if (url) window.open(url, "_blank", "noopener,noreferrer");
    } else if (down && !e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey &&
        Math.hypot(e.clientX - down.x, e.clientY - down.y) < 5) {
      const at = this.cellAt(e);
      if (at) this.send({ t: "click", ...at });
    }
    this.term.focus();
  }
  linkAt(e) {
    const at = this.cellAt(e);
    return at && linkOn(this.links || [], at.row, at.col);
  }
  readLinks() {
    const buf = this.term.buffer.active, lines = [];
    for (let y = 0; y < this.term.rows; y++) {
      const line = buf.getLine(buf.viewportY + y);
      let s = "";     // one character per column, so that indexes are columns
      for (let x = 0; line && x < this.term.cols; x++) s += (line.getCell(x)?.getChars() || " ")[0];
      lines.push(s);
    }
    this.links = findLinks(lines); this.texts = lines;
  }
  cellAt(e) {
    const g = this.grid.getBoundingClientRect();
    const row = Math.floor((e.clientY - g.top) / cell.h);
    let col = Math.floor((e.clientX - g.left) / cell.w);
    if (row < 0 || row >= this.term.rows || col < 0 || col >= this.term.cols) return null;
    // Right-to-left text is not drawn in its own columns: ask the browser which letter it is.
    const box = e.target.closest?.("b.rtl"), map = this.rows[row]?.map;
    if (box && map) {
      const p = document.caretPositionFromPoint?.(e.clientX, e.clientY), r = p ? null : document.caretRangeFromPoint?.(e.clientX, e.clientY);
      const node = p ? p.offsetNode : r?.startContainer, offset = p ? p.offset : r?.startOffset;
      const same = map.filter(m => m.node === node);
      if (same.length) {
        const m = same.find(m => offset < m.at + m.len);
        col = m ? m.x : Math.min(same.at(-1).x + same.at(-1).w, this.term.cols - 1);
      }
    }
    return { col, row };
  }
  onWheel(e) {
    if (e.ctrlKey || e.metaKey) return;
    e.preventDefault();
    const moved = e.deltaMode ? e.deltaY * cell.h : e.deltaY, size = Math.abs(moved), now = performance.now();
    if (size <= Math.abs(e.deltaX)) return;        // sideways
    // Slow turns send only a few pixels: count them double, and let every new move
    // go at least one line. Large steps are fast enough already.
    let pixels = -Math.sign(moved) * (size + Math.min(size, 40));
    if (now - (this.wheelAt || 0) > 120 || pixels * this.wheel < 0) {
      this.wheel = 0;
      pixels = Math.sign(pixels) * Math.max(Math.abs(pixels), cell.h);
    }
    this.wheelAt = now;
    this.scrollBy(pixels, e);
  }
  // pixels > 0 goes back in the output
  scrollBy(pixels, at) {
    this.wheel += pixels;
    const g = this.grid.getBoundingClientRect();
    const col = Math.floor((at.clientX - g.left) / cell.w), row = Math.floor((at.clientY - g.top) / cell.h);
    if (this.wheelTimer) return;
    const step = () => {
      this.wheelTimer = 0;
      let lines = Math.trunc(this.wheel / cell.h);
      if (this.sel && lines) {
        // Go in steps that leave a part of the old screen visible, so that the text can be followed.
        // Some programs move several lines at every step of the wheel: this.pace learns how many.
        if (this.stepAt && performance.now() - this.stepAt < 250) { this.wheelTimer = setTimeout(step, 15); return; }
        const most = Math.max(1, Math.floor(this.term.rows / 3 / (this.pace || 4)));
        lines = Math.max(-most, Math.min(most, lines));
        this.stepAt = performance.now(); this.stepLines = Math.abs(lines);
      }
      this.wheel -= lines * cell.h;
      if (lines) { this.sentAt = performance.now(); this.send({ t: "scroll", lines, col, row }); }
      if (this.sel && Math.abs(this.wheel) >= cell.h) this.wheelTimer = setTimeout(step, 15);
    };
    // The first line goes at once, the rest is collected.
    const wait = Math.max(0, 40 - (performance.now() - (this.sentAt || 0)));
    this.wheelTimer = setTimeout(step, wait);
  }
  // Sideways, for what a program cuts off at the edge, like the wide tables of Claude Code. pixels > 0 goes
  // back to the left. Only programs that read the mouse get it.
  slideBy(pixels, at) {
    this.side = (this.side || 0) + pixels;
    if (this.sideTimer) return;
    this.sideTimer = setTimeout(() => {
      this.sideTimer = 0;
      const n = Math.max(-50, Math.min(50, Math.trunc(this.side / cell.w))), g = this.grid.getBoundingClientRect();
      this.side -= n * cell.w;
      const col = Math.floor((at.clientX - g.left) / cell.w), row = Math.floor((at.clientY - g.top) / cell.h);
      if (n) this.send({ t: "mouse", events: Array(Math.abs(n)).fill([n > 0 ? 66 : 67, col, row]) });
    }, 40);
  }
  onTouch(e) {
    const t = e.touches[0] || e.changedTouches[0], now = performance.now();
    if (e.type === "touchstart") {
      clearInterval(this.glide);
      this.touch = e.touches.length > 1 ? null : { x: t.clientX, y: t.clientY, last: now, at: now, speed: 0, moved: false };
      return;
    }
    const s = this.touch;
    if (!s) return;
    if (e.type === "touchmove") {
      if (!getSelection().isCollapsed) return;
      if (!s.moved && Math.hypot(t.clientX - s.x, t.clientY - s.y) < 8) return;
      if (!s.moved) {            // the first move decides: up and down, or sideways
        s.moved = true; this.side = 0;
        s.sideways = Math.abs(t.clientX - s.x) > 1.5 * Math.abs(t.clientY - s.y);
        s.pos = s.sideways ? s.x : s.y;
        // Sideways, the line under the finger is the one where it started.
        s.go = s.sideways ? pixels => this.slideBy(pixels, { clientX: s.x, clientY: s.y }) : (pixels, at) => this.scrollBy(pixels, at);
      }
      if (e.cancelable) e.preventDefault();
      const pos = s.sideways ? t.clientX : t.clientY, by = pos - s.pos;
      s.speed = 0.6 * s.speed + 0.4 * by / Math.max(1, now - s.last);     // pixels per ms
      s.pos = pos; s.last = now;
      s.go(by, t);
      return;
    }
    this.touch = null;
    if (e.type === "touchcancel") return;
    if (s.moved) {
      if (now - s.last > 80 || Math.abs(s.speed) < 0.3) return;
      let speed = s.speed;                         // keep moving a little after a quick swipe
      const at = { clientX: t.clientX, clientY: t.clientY };
      this.glide = setInterval(() => {
        s.go(speed * 40, at);
        if (Math.abs(speed *= 0.88) < 0.05) clearInterval(this.glide);
      }, 40);
      return;
    }
    if (now - s.at > 500 || !getSelection().isCollapsed) return;           // a long press selects text
    e.preventDefault();                            // no made-up mouse events after this
    const point = { clientX: t.clientX, clientY: t.clientY, target: e.target }, url = this.linkAt(point);
    if (url) return void window.open(url, "_blank", "noopener,noreferrer");
    const at = this.cellAt(point);
    if (at) this.send({ t: "click", ...at });
    this.openKeyboard();
  }
  schedule() {
    if (this.frame) return;
    const draw = () => { this.quiet = this.quietFrom = 0; this.frame = requestAnimationFrame(() => { this.frame = 0; if (this.shown) this.draw(); }); };
    if (!this.sel) return draw();
    // A screen can come in pieces. Text is followed from whole screens, so wait for a short pause.
    const now = performance.now();
    this.quietFrom ||= now; clearTimeout(this.quiet);
    this.quiet = setTimeout(draw, now - this.quietFrom > 100 ? 0 : 16);
  }
  style(c, inverse = c.isInverse()) {
    const bgIndex = c.getBgColor();
    let fg = c.isFgRGB() ? hex(c.getFgColor()) : c.isFgPalette() ? palette(c.getFgColor() + (c.isBold() && c.getFgColor() < 8 ? 8 : 0)) : "";
    let bg = c.isBgRGB() ? hex(bgIndex) : c.isBgPalette() ? theme.bgs?.[bgIndex] || palette(bgIndex) : "";
    if (inverse) [fg, bg] = [bg || theme.bg, fg || theme.fg];
    // Keep text readable on its background. Blocks and lines are drawings: leave their color.
    if ((fg || bg) && !/^[\u2500-\u259f]/.test(c.getChars())) {
      const text = fg || theme.fg, back = bg || theme.bg;
      // On a light theme, nearly invisible text was meant to stand out (white on dark).
      const min = theme.light && contrast(text, back) < 2 ? 10 : theme.min;
      const shown = readable(text, back, min);
      if (fg || shown !== theme.fg) fg = shown;
    }
    const line = (c.isUnderline() ? "underline " : "") + (c.isStrikethrough() ? "line-through" : "");
    return { bg, plain: !line, css: (fg && `color:${fg};`) + (bg && `background:${bg};padding-block:.2em;`) + (c.isBold() ? "font-weight:700;" : "") +
      (c.isItalic() ? "font-style:italic;" : "") + (c.isDim() ? "opacity:.6;" : "") + (line && `text-decoration:${line};`) + (c.isInvisible() ? "visibility:hidden;" : "") };
  }
  draw() {
    const buf = this.term.buffer.active, { cols, rows } = this.term, fresh = [];
    while (this.rows.length > rows) this.rows.pop().remove();
    while (this.rows.length < rows) { const d = document.createElement("div"); d.className = "r"; this.rows.push(d); this.grid.append(d); }
    const curY = buf.cursorY, curX = Math.min(buf.cursorX, cols - 1);
    const scratch = buf.getNullCell(), side = buf.getNullCell();
    this.drawnCursor = false;
    this.readLinks();
    const pills = autoRtl ? this.texts.map((t, y) => this.pill(t, y)) : [], bars = autoRtl ? barRows(this.texts) : [];
    const mirror = autoRtl ? mirrored(this.texts.map((t, y) => pills[y] ? t.slice(0, pills[y][0]) + " ".repeat(pills[y][1] - pills[y][0]) + t.slice(pills[y][1]) : t), bars) : [];
    const drawing = autoRtl ? drawings(this.texts) : [], box = autoRtl && checking && this.field();
    for (let y = 0; y < rows; y++) {
      const line = buf.getLine(buf.viewportY + y), cells = [];
      let key = "";
      for (let x = 0; line && x < cols; x++) {
        const c = line.getCell(x, scratch);
        if (!c || !c.getWidth()) continue;
        // Claude Code paints its own block cursor: show our line instead of it.
        const block = y === curY && x === curX && c.isInverse() &&
          !line.getCell(x + c.getWidth(), side)?.isInverse() && !(x && line.getCell(x - 1, side)?.isInverse());
        if (block) this.drawnCursor = true;
        const s = block ? this.style(c, 0) : this.style(c), ch = c.getChars() || " ";
        if (linkOn(this.links, y, x)) s.css += (s.bg ? "" : "color:var(--accent);") + "text-decoration:underline;text-underline-offset:3px;";
        const w = c.getWidth(), before = cells.at(-1);
        // tmux 3.4 sends "⚠️" as one column and a blank. The blank also has the frame of a key such as 1️⃣.
        if (this.tmux === 304 && before?.w === 1 && before.c.endsWith("\ufe0f") && /^ \u20e3?$/.test(ch)) { before.c += ch.slice(1); before.w = 2; key += ch; continue; }
        cells.push({ c: ch, w, x, ...s });
        key += ch + "\u0001" + s.css + "\u0002";
      }
      // The cursor keeps blanks before it, so its row depends on its column.
      if (y === curY) key += "@" + curX;
      if (mirror[y]) key += "<";
      if (bars[y]) key += "|";
      if (drawing[y]) key += "+";
      const check = !!box && y >= box.top && y <= box.end;
      if (check) key += "?";
      if (key === this.keys[y]) continue;
      this.keys[y] = key;
      // The dot of a running step blinks.
      const rest = cells.slice(1).map(x => x.c).join(""), dot = /^[●⏺]$/.test(cells[0]?.c);
      const blink = !dot && cells[0]?.c === " " && this.rows[y].dotted === rest;
      this.rows[y].dotted = dot || blink ? rest : null;
      this.drawRow(this.rows[y], cells, y === curY ? curX : -1, fresh, blink, mirror[y], bars[y], pills[y], drawing[y], check);
    }
    // Persian letters are not monospaced, so a piece is a little narrower or wider than its columns.
    // Spaces always keep one width and finished words never move. A piece that is too wide first
    // uses the blank columns on its left, then squeezes its last word.
    const wide = fresh.map(b => [b, b.clientWidth, b.words.map(w => [...w.node.getClientRects()].reduce((n, q) => n + q.width, 0))]);
    for (const [box, room, widths] of wide) {
      const over = widths.reduce((n, w) => n + w, 0) - room;
      if (over <= 0.5) continue;
      const spill = Math.min(over, box.blank * cell.w), left = over - spill, last = widths.at(-1);
      if (left <= 0.5) continue;
      const fit = 1 - left / last;
      if (fit < 0.75) { box.firstChild.style.transform = `scaleX(${(room + spill) / (room + over)})`; continue; }
      const s = box.words.at(-1).node.style;
      s.display = "inline-block"; s.transformOrigin = "right"; s.transform = `scaleX(${fit})`; s.marginLeft = -left + "px";
    }
    this.placeCursor(curX, curY);
    this.follow();
  }
  // A button over the text, like "↓ Jump to bottom (ctrl+end)": an arrow and English words on a background
  // of their own. Gives its first column and the one after it.
  pill(text, y) {
    const x = text.search(/[↓↑]/), buf = this.term.buffer.active, line = x >= 0 && RTL.test(text) && buf.getLine(buf.viewportY + y);
    if (!line) return null;
    const back = n => { const c = line.getCell(n); return c && !c.isBgDefault() ? c.getBgColorMode() + ":" + c.getBgColor() : ""; }, own = back(x);
    let from = x, to = x + 1;
    while (own && from && back(from - 1) === own) from--;
    while (own && back(to) === own) to++;
    return to - from >= 10 && to - from < this.term.cols && !RTL.test(text.slice(from, to)) ? [from, to] : null;
  }
  drawRow(row, cells, curX, fresh, blink, mirror, bars, pill, drawing, check) {
    row.textContent = ""; row.map = []; row.lines = [];
    const pieces = autoRtl ? splitRow(cells, blink, mirror, bars, pill && pill.map(x => { const n = cells.findIndex(c => c.x >= x); return n < 0 ? cells.length : n; }), drawing) : leftToRight(cells, 0, cells.length);
    for (const p of pieces) {
      if (!p.rtl) { this.spans(row, cells, p.from, p.to, row, true); continue; }
      const box = document.createElement("b"), inner = document.createElement("i");
      box.className = check ? "rtl check" : "rtl";
      if (check && SAFARI) box.style.whiteSpace = "nowrap";
      else if (check) box.style.wordSpacing = cell.w - fontSize * CHECK_SPACE + "px";
      // Only drawn in another place: the text on the page stays in its order, for copying on a phone.
      if (p.shift) { box.style.position = "relative"; box.style.left = p.shift * cell.w + "px"; }
      box.style.width = cells.slice(p.from, p.to).reduce((n, x) => n + x.w, 0) * cell.w + "px";
      const last = cells[p.to - 1];
      if (p.line) row.lines.push([cells[p.from].x, last.x + last.w]);
      let end = p.to;
      while (end > p.from && cells[end - 1].c === " " && cells[end - 1].bg === last.bg && cells[end - 1].plain && cells[end - 1].x >= curX) end--;
      if (last.bg) box.style.background = last.bg;
      let free = p.from;       // blank columns before the piece, keeping a small gap
      while (p.shift === undefined && free > 0 && p.from - free < 2 && cells[free - 1].c === " " && cells[free - 1].plain) free--;
      box.blank = Math.max(0, p.from - free - 0.3);
      box.words = this.spans(inner, cells, p.from, end, row, false, check);
      // The box paints this color in the exact height of the row; larger letters would not.
      if (last.bg) for (const w of box.words) if (w.bg === last.bg) w.node.style.background = "none";
      box.append(inner); row.append(box); fresh.push(box);
    }
  }
  // Off the grid, a span ends after each space, so that every space can have its own width.
  // check: the font looks at the letters before and after, so a span goes on over the spaces. Words in English keep their font.
  spans(parent, cells, from, to, row, grid, check) {
    const texts = cells.slice(from, to).map(x => x.c), words = [], marks = grid ? new Set() : ltrMarks(texts), lines = grid ? marks : lineMarks(texts);
    if (!grid) for (const i of turnedArrows(texts)) cells[from + i].css += "display:inline-block;transform:scaleX(-1);";
    const latin = check ? latinWords(texts) : new Set();
    // There, blanks that would be lost are on their own.
    if (check && SAFARI) texts.forEach((c, n) => { if (c === " " && [texts[n - 1], texts[n + 1]].some(x => x === undefined || x === " ")) latin.add(n); });
    for (let i = from; i < to;) {
      const start = i, css = cells[i].css;
      // On the grid, wide and unusual characters get their exact cell width.
      const odd = grid && (cells[i].w > 1 || unusual(cells[i].c));
      const node = document.createTextNode("");
      let text = "";
      do {
        if (marks.has(i - from)) text += "\u200e";
        if (lines.has(i - from)) text += "\u200f";
        row.map.push({ x: cells[i].x, w: cells[i].w, node, at: text.length, len: cells[i].c.length }); text += cells[i++].c;
        if (i === to && marks.has(i - from)) text += "\u200e";
      } while (!odd && i < to && cells[i].css === css && (grid || (check ? latin.has(i - from) === latin.has(start - from) : cells[i - 1].c !== " ")) && !(grid && (cells[i].w > 1 || unusual(cells[i].c))));
      node.data = text;
      const s = document.createElement("span");
      if (css) s.style.cssText = css;
      if (odd) { s.style.display = "inline-block"; s.style.width = cells[start].w * cell.w + "px"; s.style.height = "var(--h)"; s.style.verticalAlign = "top"; }
      if (text.includes("\ufe0f")) s.className = "sign"; else if (latin.has(start - from)) s.className = "latin";
      // An older tmux gives such an emoji one column only: make it small enough to be whole.
      if (odd && cells[start].w === 1 && text.includes("\ufe0f")) s.style.fontSize = ".5em";
      if (odd && boxScale !== 1 && /[\u2500-\u259f]/.test(text)) {
        s.style.width = cell.w / boxScale + "px"; s.style.marginRight = cell.w - cell.w / boxScale + "px";
        s.style.transform = `scaleX(${boxScale})`; s.style.transformOrigin = "left";
      }
      s.append(node); parent.append(s);
      if (!grid) words.push({ node: s, bg: cells[start].bg, columns: cells.slice(start, i).reduce((n, x) => n + x.w, 0), space: cells[i - 1].c === " " });
    }
    return words;
  }
  placeCursor(x, y) {
    const map = this.rows[y]?.map || [], n = map.findIndex(m => x >= m.x && x < m.x + m.w);
    const m = map[n], prev = n < 0 ? map.at(-1) : map[n - 1];
    const box = m => m?.node.parentElement.closest("b.rtl");
    const hidden = this.term._core?.coreService?.isCursorHidden && !this.drawnCursor;
    this.cursor.style.display = hidden ? "none" : "";
    const g = this.grid.getBoundingClientRect();
    let left = x * cell.w;
    if (!box(m) && box(prev)) {
      // Just after right-to-left text: the next letter goes on its left side.
      left = box(prev).firstChild.getBoundingClientRect().left - g.left - 1;
    } else if (m) {
      const r = document.createRange();
      r.setStart(m.node, m.at); r.setEnd(m.node, m.at + m.len);
      const b = r.getBoundingClientRect(), text = m.node.data.substr(m.at, m.len);
      // The line stands before the letter: on its right side when that is Persian.
      left = (box(m) && !/[A-Za-z0-9]/.test(text) ? b.right - 1 : b.left) - g.left;
    }
    this.cursor.style.cssText += `;left:${Math.max(0, left)}px;top:${y * cell.h}px;height:${cell.h}px`;
  }
  // The selection: two ends, each a line of this.sel.track and a column. A rectangle uses the
  // columns as they are seen, other selections the columns of the text.
  readRow(y, cut) {
    const left = this.grid.getBoundingClientRect().left, range = document.createRange();
    return (this.rows[y]?.map || []).filter(m => m.x + m.w <= cut).map(m => {
      let middle = (m.x + m.w / 2) * cell.w;
      if (m.node.parentElement?.closest("b.rtl")) {
        range.setStart(m.node, m.at); range.setEnd(m.node, m.at + m.len);
        const q = range.getBoundingClientRect();
        middle = (q.left + q.right) / 2 - left;
      }
      return { x: m.x, w: m.w, c: m.node.data.substr(m.at, m.len), middle };
    });
  }
  select(from, block) {
    const track = new Track(this.texts, (y, cut) => this.readRow(y, cut));
    this.sel = { track, block, from, to: from, done: false, text: "" };
    track.covers = v => { const s = this.sel; return !!s && v >= Math.min(s.from.v, s.to.v) && v <= Math.max(s.from.v, s.to.v); };
    track.keep = v => !!this.sel?.done && track.covers(v);
    return this.sel;
  }
  unselect() {
    if (!this.sel) return;
    this.sel = null; this.stepAt = 0; this.paint();
  }
  // The end of the selection follows the mouse, also when the text moves under it.
  extend(x, y) {
    const s = this.sel, t = s.track, g = this.grid.getBoundingClientRect();
    if (t.lost) return;
    const row = Math.min(Math.max(Math.floor((y - g.top) / cell.h), t.top), t.bottom);
    s.to = { v: row + t.offset, ...this.spot(x, g.top + (row + .5) * cell.h) };
    this.paint();
  }
  // The column of the text and the column seen at a point.
  spot(x, y) {
    const g = this.grid.getBoundingClientRect(), row = Math.min(Math.max(Math.floor((y - g.top) / cell.h), 0), this.term.rows - 1);
    const seen = Math.min(Math.max(Math.round((x - g.left) / cell.w), 0), this.term.cols);
    const at = letterAt(this, x, y);
    return { col: at ? columnOf(this.rows[row], ...at) ?? seen : seen, seen };
  }
  // After every drawing: find where the selected text is now.
  follow() {
    const s = this.sel;
    if (s) {
      const before = s.track.offset;
      if (this.texts.some((t, y) => t !== s.track.last[y]) || this.texts.length !== s.track.last.length) {
        s.track.update(this.texts);
        const by = Math.abs(s.track.offset - before);
        if (by && this.stepAt) this.pace = Math.max(1, by / this.stepLines);
        this.stepAt = 0;
        if (!s.done && drag?.on) this.extend(drag.x, drag.y);
      }
    }
    this.paint();
  }
  ends() {
    const { from, to } = this.sel;
    return from.v < to.v || from.v === to.v && from.col <= to.col ? [from, to] : [to, from];
  }
  selected() {
    const s = this.sel, [a, b] = this.ends(), out = [];
    const left = Math.min(a.seen, b.seen) * cell.w, right = Math.max(a.seen, b.seen) * cell.w;
    for (let v = a.v; v <= b.v; v++) {
      let line = "", before = null;
      for (const m of s.track.lines.get(v)?.data || []) {
        const inside = s.block ? m.middle > left && m.middle < right : (v > a.v || m.x >= a.col) && (v < b.v || m.x < b.col);
        if (!inside) { before = null; continue; }
        // Blanks at the end of a Persian cell are not drawn: put them back.
        if (before) line += " ".repeat(Math.max(0, m.x - before.x - before.w));
        line += m.c; before = m;
      }
      out.push(line);
    }
    return out.join("\n");
  }
  paint() {
    const bars = [], add = (left, right, y, rows = 1) => {
      const bar = document.createElement("div");
      bar.className = "bar";
      bar.style.cssText = `left:${left}px;top:${y * cell.h}px;width:${right - left}px;height:${rows * cell.h}px`;
      bars.push(bar);
    };
    const s = this.sel, native = s ? null : nativeEnds(this);
    if (s && !s.track.lost || native) {
      const [a, b] = native || this.ends(), t = s?.track || { offset: 0, top: 0, bottom: this.rows.length - 1 };
      const top = Math.max(t.top, a.v - t.offset), bottom = Math.min(t.bottom, b.v - t.offset);
      if (s?.block) {
        if (top <= bottom && a.seen !== b.seen) add(Math.min(a.seen, b.seen) * cell.w, Math.max(a.seen, b.seen) * cell.w, top, bottom - top + 1);
      } else {
        for (let y = top; y <= bottom; y++) {
          const v = y + t.offset;
          if (s?.track.lines.get(v)?.gone) continue;
          for (const [left, right] of this.runs(y, v > a.v ? 0 : a.col, v < b.v ? Infinity : b.col)) add(left, right, y);
        }
      }
    }
    for (const bar of this.bars || []) bar.remove();
    this.bars = bars;
    this.grid.append(...bars);
  }
  // Where the text between two columns is on the screen, without the blanks around it.
  runs(y, from, to) {
    const map = (this.rows[y]?.map || []).filter(m => m.x >= from && m.x < to), blank = m => !m.node.data.substr(m.at, m.len).trim();
    while (map.length && blank(map[0])) map.shift();
    while (map.length && blank(map.at(-1))) map.pop();
    const left = this.grid.getBoundingClientRect().left, range = document.createRange(), found = [];
    for (let i = 0; i < map.length;) {
      const first = map[i];
      while (i < map.length && map[i].node === first.node) i++;
      range.setStart(first.node, first.at); range.setEnd(first.node, map[i - 1].at + map[i - 1].len);
      for (const q of range.getClientRects()) if (q.width) found.push([q.left - left, q.right - left]);
    }
    return found.sort((a, b) => a[0] - b[0]).reduce((done, r) => {
      const last = done.at(-1);
      if (last && r[0] <= last[1] + 3) last[1] = Math.max(last[1], r[1]); else done.push(r);
      return done;
    }, []);
  }
  close() {
    this.closed = true; clearTimeout(this.timer); this.ws?.close(); this.term.dispose(); this.el.remove();
    const i = tabs.indexOf(this);
    tabs.splice(i, 1);
    layout = keepEven(layout, swapIn(layout, this, null));
    if (active === this) { active = null; if (tabs.length) select(onPage()[0] || tabs[Math.min(i, tabs.length - 1)]); }
    else arrange();
    save(); drawTabs();
    if (!tabs.length) showMenu();
  }
}

const isMac = /Mac|iPhone|iPad/.test(navigator.platform);
const linkKey = e => isMac ? e.metaKey : e.ctrlKey;

const COLORS = ["#ff7b72", "#ffb454", "#e3d341", "#7ee787", "#56d4dd", "#6cb6ff", "#d2a8ff"];
let colors = store.get("colors", {}), alerts = store.get("alerts", false), dragged = null, toastTimer;

function toast(text, brief = false) {
  $("toast").classList.toggle("brief", brief);
  $("toast").textContent = text; $("toast").hidden = !text;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { $("toast").hidden = true; }, brief ? 900 : 4000);
}

// Claude Code states pushed by the server: busy, ask or idle.
const LONG = 15000;
const watching = t => t.shown && !noting && !document.hidden && document.hasFocus();
function onStates(states) {
  let changed = false;
  for (const t of tabs) {
    const now = states[t.id], was = t.state;
    if (now === was) continue;
    t.state = now; changed = true;
    if (now === "busy") { t.alert = null; if (was !== "ask") t.since = Date.now(); }
    if (!was) continue;
    if (watching(t)) {      // on screen: only a sound and a notice, and only after a longer wait
      if (now !== "busy" && was === "busy" && Date.now() - (t.since || Date.now()) >= LONG) popup(t, now === "ask" ? "ask" : "done");
      continue;
    }
    if (now === "ask") notify(t, "ask");
    else if (now === "idle" && was === "busy") notify(t, "done");
  }
  if (changed) drawTabs();
}
// How much of the Claude plan is used. Only on a tab with Claude Code in it.
let usage = {};
const LIMITS = [["session", "5h", "5-hour limit"], ["week", "Week", "Weekly limit"]];
function resetsIn(at) {
  const minutes = Math.round((at * 1000 - Date.now()) / 60000), d = Math.floor(minutes / 1440), h = Math.floor(minutes / 60) % 24;
  if (!at || minutes <= 0) return "";
  const when = new Date(at * 1000).toLocaleString([], { weekday: d ? "short" : undefined, hour: "2-digit", minute: "2-digit" });
  return ` · resets in ${d ? `${d}d ${h}h` : h ? `${h}h ${minutes % 60}m` : `${minutes}m`} (${when})`;
}
const usageText = () => LIMITS.filter(([id]) => usage[id]).map(([id, , name]) => `${name}: ${usage[id].used}% used${resetsIn(usage[id].resets)}`).join("\n");
function drawUsage() {
  const b = $("usage"), shown = LIMITS.filter(([id]) => usage[id]);
  b.hidden = !active?.state || !shown.length;
  if (b.hidden) return;
  b.replaceChildren(...shown.map(([id, label]) => {
    const { used } = usage[id], m = document.createElement("span"), n = document.createElement("b");
    m.className = "meter" + (used >= 90 ? " full" : used >= 70 ? " high" : "");
    m.style.setProperty("--used", Math.min(used, 100) + "%");
    n.textContent = used + "%"; m.append(label + " ", n);
    return m;
  }));
  b.title = usageText(); b.setAttribute("aria-label", "Claude usage. " + usageText());
}
$("usage").onclick = () => { drawUsage(); toast(usageText()); active?.term.focus(); };
$("usage").onpointerenter = drawUsage;       // the time left, as of now
function notify(t, kind) {
  t.alert = kind;
  popup(t, kind);
}
function popup(t, kind) {
  if (!alerts || !("Notification" in window) || Notification.permission !== "granted") return;
  const n = systemNotice(t.name, kind === "ask" ? "Claude needs your answer" : "Claude has finished", "webterm-" + t.id);
  n.onclick = () => { window.focus(); n.close(); if (tabs.includes(t)) select(t); };
}
// The operating system plays its own notification sound. `renotify` keeps the sound
// when an older notice from the same session is still in the notification list.
const systemNotice = (title, body, tag) => new Notification(title, { body, tag, renotify: true, silent: false });
function sawActive() {
  const seen = tabs.filter(t => t.alert && watching(t));
  for (const t of seen) t.alert = null;
  if (seen.length) drawTabs();
}

// A phone may drop the connection while its gallery is open.
async function connected(tab) {
  for (let i = 0; i < 40 && !tab.open(); i++) await new Promise(done => setTimeout(done, 250));
  if (!tab.open()) throw new Error("Not connected. Try again.");
}
async function addImages(files) {
  const tab = active, images = [...files].filter(f => f.type.startsWith("image/"));
  if (!tab) return;
  if (!images.length) return toast("Only images can be added");
  for (const f of images) {
    toast("Uploading image…");
    try {
      const r = await fetch("/api/upload", { method: "POST", headers: { "Content-Type": "application/octet-stream" }, body: f });
      const data = await r.json().catch(() => ({}));
      if (r.status === 401) showLogin();
      if (!r.ok) throw new Error(data.error || "Upload failed");
      await connected(tab);
      tab.term.paste(data.path);
      tab.term.input(" ");
      toast("Image added");
    } catch (e) { return toast(e.message); }
  }
  if (tab === active) tab.term.focus();
}

function pickColor(t, x, y) {
  const set = c => { c ? colors[t.name] = c : delete colors[t.name]; store.set("colors", colors); $("colors").hidePopover(); drawTabs(); };
  const row = document.createElement("div"), item = (text, run) => {
    const b = button(text, "", () => { $("colors").hidePopover(); run(); });
    b.className = "item"; b.setAttribute("role", "menuitem");
    return b;
  };
  row.className = "swatches";
  row.append(...COLORS.map((c, i) => { const b = button("", "Color " + (i + 1), () => set(c)); b.style.background = c; return b; }), button("×", "No color", () => set("")));
  $("colors").replaceChildren(item(pins[t.name] ? "Unpin" : "Pin", () => pin(t)), item("Rename…", () => rename(t)),
    ...t === active ? [] : [item("Open on the right", () => openBeside(t, "right")), item("Open below", () => openBeside(t, "bottom"))],
    ...t.shown && leaves().length > 1 ? [item("Close its part of the page", () => show(swapIn(layout, t, null), t === active ? null : active))] : [], row);
  $("colors").style.left = Math.min(x, innerWidth - 300) + "px"; $("colors").style.top = y + "px";
  $("colors").showPopover();
}

// Closed by hand: an automatic popover would close when the right button is released.
document.addEventListener("pointerdown", e => { if (!e.target.closest("#colors") && $("colors").matches(":popover-open")) $("colors").hidePopover(); }, true);
document.addEventListener("keydown", e => {
  if (e.key !== "Escape" || !$("colors").matches(":popover-open")) return;
  e.preventDefault(); e.stopImmediatePropagation(); $("colors").hidePopover();
}, true);

// Pinned tabs stand first and cannot be closed by accident.
let pins = store.get("pins", {});
const pinsFirst = () => tabs.sort((a, b) => !!pins[b.name] - !!pins[a.name]);
function pin(t) {
  pins[t.name] ? delete pins[t.name] : pins[t.name] = true;
  store.set("pins", pins); pinsFirst(); save(); drawTabs();
}
const PIN = '<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path fill="currentColor" d="M8 2h8v2l-1.5 1v6l3.5 3v2h-5v6l-1 1-1-1v-6H6v-2l3.5-3V5L8 4z"/></svg>';
// The notes take the place of the terminal until a tab, the button or Esc brings it back.
// Or they float in a small window over it, on every tab, with their own text size and opacity.
let noting = false;      // they have the whole place
const float = { on: false, open: false, x: 1e6, y: 12, w: 340, h: 260, size: 11, opacity: 85, color: "", ...store.get("float", {}) };
const keepFloat = () => store.set("float", float);
const notes = new Notes($("note-text"), { rtl: () => autoRtl, store, message: toast, status: text => { $("note-status").textContent = text; } });
function fitNotes() {
  const s = $("notes").style, room = $("screens"), text = $("note-text").style, size = float.on ? float.size : fontSize;
  text.fontSize = size + "px"; text.lineHeight = Math.round(size * 1.5) + "px";
  $("notes").classList.toggle("float", float.on);
  // Kept inside the page. What was chosen stays, for when the page is larger again.
  const w = Math.min(float.w, room.clientWidth), h = Math.min(float.h, room.clientHeight);
  const px = (key, n) => { s[key] = float.on ? n + "px" : ""; };
  px("width", w); px("height", h);
  px("left", Math.max(0, Math.min(float.x, room.clientWidth - w - 12))); px("top", Math.max(0, Math.min(float.y, room.clientHeight - h)));
  paintNotes();
  s.setProperty("--opacity", float.opacity / 100); $("note-opacity").value = float.opacity;
  const b = $("note-float"), label = float.on ? "Back to the whole page" : "Keep on top, in a small window";
  b.innerHTML = float.on ? "⤢" : PIN; b.title = label; b.setAttribute("aria-label", label);
  notes.editor.repaint();
}
// Like a sticky note: the whole window gets the color, and its text and buttons one that is easy to read on it.
let painted = [];
function paintNotes() {
  const s = $("notes").style, c = float.on && float.color;
  for (const k of painted) s.removeProperty(k);
  painted = []; s.colorScheme = "";
  if (!c) return;
  const light = contrast("#000000", c) > contrast("#ffffff", c), ink = light ? "#1a1a1a" : "#ffffff";
  const all = { ...pageColors({ bg: c, fg: ink, accent: ink, light, min: 4.5 }), "--select": mix(c, light ? "#000000" : "#ffffff", .25), "--select-blend": light ? "darken" : "lighten" };
  for (const [k, v] of Object.entries(all)) s.setProperty(k, v);
  painted = Object.keys(all); s.colorScheme = light ? "light" : "dark";
}
function pickNoteColor(x, y) {
  const row = document.createElement("div"), box = $("colors");
  row.className = "swatches";
  row.append(...["", ...COLORS].map((c, i) => {
    const b = button("", c ? "Color " + i : "Color of the page", () => { float.color = c; keepFloat(); fitNotes(); box.hidePopover(); });
    b.style.background = c || theme.bg; b.setAttribute("aria-pressed", c === float.color);
    return b;
  }));
  box.replaceChildren(row); box.showPopover();
  box.style.left = Math.max(8, Math.min(x, innerWidth - box.offsetWidth - 8)) + "px";
  box.style.top = Math.max(8, Math.min(y + 12, innerHeight - box.offsetHeight - 8)) + "px";
}
// on: open or closed. floating: in the small window or on the whole page.
async function showNotes(on, floating = float.on, focus = true) {
  if (on && !floating) showFind(false);
  if (on) try { await notes.load(); } catch (e) { return toast(e.message); }
  noting = on && !floating; float.on = floating; float.open = on && floating; keepFloat();
  $("notes").hidden = !on; $("note").setAttribute("aria-pressed", on); $("app").classList.toggle("noting", noting);
  fitNotes();
  if (!on) notes.save();
  else if (focus) $("note-text").focus();
  drawTabs();
}
function closeNotes() { showNotes(false); active?.fit(); active?.term.focus(); }
$("note").onclick = () => $("notes").hidden ? showNotes(true) : closeNotes();
$("note-close").onclick = closeNotes;
$("note-strike").onmousedown = e => e.preventDefault();      // the text stays selected
$("note-strike").onclick = () => notes.editor.strike();
$("note-float").onclick = () => showNotes(true, !float.on);
for (const [id, by] of [["note-smaller", -1], ["note-bigger", 1]]) $(id).onclick = () => { float.size = Math.max(7, Math.min(28, float.size + by)); keepFloat(); fitNotes(); };
$("note-opacity").oninput = e => { float.opacity = +e.target.value; keepFloat(); fitNotes(); };
$("notes").addEventListener("keydown", e => {
  if (e.key !== "Escape" || e.isComposing) return;
  e.preventDefault();
  if (float.on) active?.term.focus(); else closeNotes();       // the small window stays
});
$("note-page").addEventListener("click", e => { if (e.target === $("note-page")) $("note-text").focus(); });
// Move the window by its bar, change its size at every side and corner. A click there without a move opens the colors.
function dragNotes(el, side) {
  el.addEventListener("pointerdown", e => {
    if (!float.on || e.button || e.target !== el && e.target !== $("note-title")) return;
    e.preventDefault(); el.setPointerCapture(e.pointerId);
    const n = $("notes"), from = { x: n.offsetLeft, y: n.offsetTop, w: n.offsetWidth, h: n.offsetHeight }, room = $("screens");
    const within = (v, low, high) => Math.max(low, Math.min(Math.max(low, high), v));
    let moved = false;
    const move = m => {
      if (!(moved ||= Math.hypot(m.clientX - e.clientX, m.clientY - e.clientY) > 3)) return;
      const dx = m.clientX - e.clientX, dy = m.clientY - e.clientY, right = from.x + from.w, bottom = from.y + from.h;
      if (!side) { float.x = within(from.x + dx, 0, room.clientWidth - from.w - 12); float.y = within(from.y + dy, 0, room.clientHeight - from.h); }
      if (side.includes("e")) { float.x = from.x; float.w = within(from.w + dx, 200, room.clientWidth - from.x - 12); }
      if (side.includes("s")) { float.y = from.y; float.h = within(from.h + dy, 90, room.clientHeight - from.y); }
      if (side.includes("w")) { float.x = within(from.x + dx, 0, right - 200); float.w = right - float.x; }
      if (side.includes("n")) { float.y = within(from.y + dy, 0, bottom - 90); float.h = bottom - float.y; }
      fitNotes();
    };
    const up = u => { if (!moved) pickNoteColor(u.clientX, u.clientY); };
    const end = () => { el.removeEventListener("pointermove", move); el.removeEventListener("pointerup", up); keepFloat(); };
    el.addEventListener("pointermove", move); el.addEventListener("pointerup", up); el.addEventListener("lostpointercapture", end, { once: true });
  });
}
dragNotes($("note-bar"), "");
for (const side of ["n", "s", "e", "w", "ne", "nw", "se", "sw"]) {
  const g = document.createElement("div");
  g.className = "grip"; g.dataset.side = side; $("notes").append(g); dragNotes(g, side);
}
addEventListener("pagehide", () => notes.save());
// Search in the whole session, also what is no longer on the screen. The server does it, see search.py.
let finding = null, findTimer, findSent = "";
function findNow() {
  clearTimeout(findTimer); findTimer = 0;
  const text = $("find-text").value.trim();
  if (text === findSent) return false;
  $("find-count").textContent = "…";
  if (finding.send({ t: "find", text })) findSent = text;
  return true;
}
function findStep(step) { if (!findNow() && findSent) finding.send({ t: "find", step }); $("find-text").focus(); }
function onFound(tab, m) {
  if (tab !== finding || !m.error && m.text !== findSent.split(/\s+/).join(" ")) return;      // an answer for an older text
  $("find-count").textContent = m.error || !m.text ? "" : m.total ? `${m.at} of ${m.total}` : "Not found";
  if (m.error) { findSent = ""; toast(m.error); }
}
function showFind(on) {
  if (on === !!finding || on && !active?.open()) return;
  if (on) { if (noting) showNotes(false); showTools(false); finding = active; findSent = ""; }
  else { clearTimeout(findTimer); finding.send({ t: "find", close: true }); finding = null; }
  $("finder").hidden = !on; $("find").setAttribute("aria-pressed", on);
  $("find-text").value = $("find-count").textContent = "";
  if (on) $("find-text").focus(); else active?.term.focus();
}
$("find").onclick = () => showFind(!finding);
$("find-close").onclick = () => showFind(false);
$("find-newer").onclick = () => findStep("newer");
$("finder").onsubmit = e => { e.preventDefault(); findStep("older"); };
$("find-text").addEventListener("input", () => { clearTimeout(findTimer); findTimer = setTimeout(findNow, 250); });
$("finder").addEventListener("keydown", e => {
  if (e.isComposing) return;
  if (e.key === "Escape") { e.preventDefault(); showFind(false); }
  if (e.key === "Enter" && e.shiftKey) { e.preventDefault(); findStep("newer"); }
});
const save = () => store.set("tabs", { names: tabs.map(t => t.name), active: active?.name, layout: eachLeaf(layout, t => t.empty ? t : t.name) });

// Several tabs side by side. The layout is a tab, or two parts next to each other (row) or one above the
// other, where the first one gets the share `at`. A part can be divided again. An empty part, { empty: true },
// shows a list to choose its tab from.
let layout = null, dividers = [], picks = new Map();
function eachLeaf(node, fn) {
  if (!node?.parts) return node ? fn(node) : null;
  const parts = node.parts.map(p => eachLeaf(p, fn)).filter(Boolean);      // without a part, the other one gets its room
  return parts.length > 1 ? { row: node.row, at: node.at, parts } : parts[0] || null;
}
const swapIn = (node, from, to) => eachLeaf(node, t => t === from ? to : t);
// Every tab and every divided part, with its place on the page.
function boxes(node, box = WHOLE) {
  if (!node?.parts) return node ? [[node, box]] : [];
  const { x, y, w, h } = box, { row, at, parts: [a, b] } = node;
  return [[node, box], ...boxes(a, row ? { x, y, w: w * at, h } : { x, y, w, h: h * at }),
    ...boxes(b, row ? { x: x + w * at, y, w: w * (1 - at), h } : { x, y: y + h * at, w, h: h * (1 - at) })];
}
// Parts in one line are even when all are as large as each other. They stay so when one comes or goes.
const partsIn = (n, row) => n.parts && n.row === row ? partsIn(n.parts[0], row) + partsIn(n.parts[1], row) : 1;
const share = n => partsIn(n.parts[0], n.row) / partsIn(n, n.row);
const evened = n => n?.parts ? { row: n.row, at: share(n), parts: n.parts.map(evened) } : n;
const keepEven = (old, next) => boxes(old).every(([n]) => !n.parts || Math.abs(n.at - share(n)) < .01) ? evened(next) : next;
const leaves = (node = layout) => boxes(node).map(([t]) => t).filter(t => !t.parts);
const onPage = () => leaves().filter(t => !t.empty);
// Puts everything in its place. While a divider moves, the terminals get their new size only when it rests.
function arrange(resize = true) {
  const all = new Map(boxes(layout)), split = all.size > 1;
  for (const t of tabs) {
    const place = all.get(t), was = t.shown && t.sizedFor === JSON.stringify(place);
    t.shown = !!place;
    t.el.classList.toggle("hide", !place); t.el.classList.toggle("on", split && t === active);
    if (!place) continue;
    t.place = place;
    if (!resize) t.put();
    else if (!was) { t.sizedFor = JSON.stringify(place); t.fit(); }
  }
  const nodes = [...all.keys()].filter(n => n.parts);
  if (nodes.length !== dividers.length || nodes.some((n, i) => n !== dividers[i].node)) {
    for (const d of dividers) d.remove();
    dividers = nodes.map(divider);
    $("screens").append(...dividers);
  }
  for (const d of dividers) {
    const { x, y, w, h } = all.get(d.node), { row, at } = d.node, s = d.style;
    s.left = (row ? x + w * at : x) * 100 + "%"; s.top = (row ? y : y + h * at) * 100 + "%";
    s.width = row ? "" : w * 100 + "%"; s.height = row ? h * 100 + "%" : "";
  }
  for (const [n, el] of picks) if (!all.has(n)) { el.remove(); picks.delete(n); }
  for (const [n, p] of all) {
    if (!n.empty) continue;
    if (!picks.has(n)) { const el = document.createElement("div"); el.className = "pick"; picks.set(n, el); $("screens").append(el); }
    for (const [k, v] of [["left", p.x], ["top", p.y], ["width", p.w], ["height", p.h]]) picks.get(n).style[k] = v * 100 + "%";
  }
  drawPicks();
  const { x, y, w } = active?.place || WHOLE, f = $("finder").style;       // the search stands in its own part
  f.setProperty("--right", (1 - x - w) * 100 + "%"); f.setProperty("--top", y * 100 + "%"); f.setProperty("--width", w * 100 + "%");
}
function show(next, tab) { layout = keepEven(layout, next); select(tab || onPage()[0] || active); }
// The lists in the empty parts: the tabs that are not on the page, then the sessions without a tab.
function drawPicks() {
  const free = tabs.filter(t => !t.shown), more = sessions.filter(s => !tabs.some(t => t.id === s.id));
  const key = JSON.stringify([free.map(t => [t.id, t.name, colors[t.name]]), more.map(s => [s.id, s.name])]);
  for (const [node, el] of picks) {
    if (el.key === key) continue;       // not under the mouse, for nothing
    el.key = key;
    const box = document.createElement("div"), title = document.createElement("h2");
    title.textContent = "Which tab goes here?";
    const item = (text, run, color) => {
      const b = button(text, "", run);
      b.dir = "auto";
      if (color) b.style.setProperty("--tab", color);
      return b;
    };
    box.append(title, ...free.map(t => item(t.name, () => select(t, true, node), colors[t.name])),
      ...more.map(s => { const b = item(s.name, () => openSession(s.id, true, node)); b.className = "sub"; b.title = "Not open in a tab yet"; return b; }),
      item("+ New session", () => newSession(node)), item("× Close this part", () => show(swapIn(layout, node, null), active)));
    for (const b of [...box.children].slice(-2)) b.className = "sub";
    el.replaceChildren(box);
  }
}
// The line between two parts. Moved to an end it closes the part there; a double click makes the parts equal.
function divider(node) {
  const d = document.createElement("div");
  d.className = "divider " + (node.row ? "row" : "column"); d.node = node;
  d.setAttribute("role", "separator"); d.setAttribute("aria-orientation", node.row ? "vertical" : "horizontal");
  d.onmousedown = e => e.preventDefault();       // the terminal keeps the focus
  d.ondblclick = () => { node.at = share(node); arrange(); save(); };
  d.onpointerdown = e => {
    if (e.button) return;
    d.setPointerCapture(e.pointerId);
    let timer, before = node.at, moved = false;
    d.onpointermove = m => {
      if (!(moved ||= Math.hypot(m.clientX - e.clientX, m.clientY - e.clientY) > 3)) return;
      const r = $("screens").getBoundingClientRect(), box = boxes(layout).find(([n]) => n === node)?.[1];
      if (!box) return;
      const size = node.row ? box.w * r.width : box.h * r.height, least = Math.min(node.row ? LEAST.w : LEAST.h, size / 2);
      const pos = node.row ? m.clientX - r.left - box.x * r.width : m.clientY - r.top - box.y * r.height;
      node.at = pos < least / 2 ? 0 : pos > size - least / 2 ? 1 : Math.min(Math.max(pos, least), size - least) / size;
      arrange(false);
      clearTimeout(timer);
      if (node.at % 1) timer = setTimeout(arrange, 120);
    };
    d.onlostpointercapture = () => {
      clearTimeout(timer); d.onpointermove = d.onlostpointercapture = null;
      if (!moved) return;
      if (node.at % 1) { arrange(); return save(); }
      const gone = leaves(node.parts[node.at]);
      node.at = before; arrange(false);
      show(eachLeaf(layout, t => gone.includes(t) ? null : t), gone.includes(active) ? null : active);
    };
  };
  return d;
}
// The layout after a tab was put on a side of another one, or in its middle: then it takes its place.
function moved(t, target, side) {
  const here = leaves().includes(t);
  if (side === "middle") return t === target ? null : eachLeaf(layout, x => x === target ? t : x === t ? target : x);
  let other = target;
  if (t === target) {        // the only one on the page: an empty part comes next to it
    if (leaves().length > 1) return null;
    other = { empty: true };
  }
  const pair = { row: side === "left" || side === "right", at: .5, parts: side === "left" || side === "top" ? [t, other] : [other, t] };
  const next = keepEven(layout, t === target ? pair : eachLeaf(here ? swapIn(layout, t, null) : layout, x => x === target ? pair : x));
  return roomFor(next) ? next : null;
}
function roomFor(next) {
  const { clientWidth: W, clientHeight: H } = $("screens");
  return boxes(next).every(([, b]) => b.w * W >= LEAST.w && b.h * H >= LEAST.h);
}
function openBeside(t, side) {
  const next = moved(t, active, side);
  if (next) show(next, t); else toast("There is not enough room for this");
}
// Ready layouts. The numbers are the tabs that are on the page already. The other parts are empty.
const line = (row, ...parts) => evened(parts.reduceRight((b, a) => ({ row, at: .5, parts: [a, b] })));
const LAYOUTS = [["One tab", 1], ["Two columns", line(true, 1, 2)], ["Three columns", line(true, 1, 2, 3)],
  ["Two rows", line(false, 1, 2)], ["Three rows", line(false, 1, 2, 3)], ["One large, two on the right", line(true, 1, line(false, 2, 3))],
  ["One large, two on the left", line(true, line(false, 1, 2), 3)], ["Two by two", line(true, line(false, 1, 2), line(false, 3, 4))]];
const shape = n => n?.parts ? (n.row ? "r" : "c") + `(${n.parts.map(shape)})` : "1";
function useLayout(form, n) {
  if (!active) return toast("Open a session first");
  const on = onPage();
  while (on.length > n) on.splice(on.findLastIndex(t => t !== active), 1);
  const next = eachLeaf(form, i => on[i - 1] || { empty: true });
  if (!roomFor(next)) return toast("There is not enough room for this");
  layout = next; select(active);
}
function drawLayouts() {
  $("layouts").replaceChildren(...LAYOUTS.map(([name, form]) => {
    const n = leaves(form).length, b = button("", "", () => { $("layouts").hidePopover(); showTools(false); useLayout(form, n); });
    b.innerHTML = '<svg viewBox="0 0 32 22" width="32" height="22" aria-hidden="true">' + boxes(form).filter(([l]) => !l.parts).map(([, p]) =>
      `<rect x="${p.x * 32 + 1}" y="${p.y * 22 + 1}" width="${p.w * 32 - 2}" height="${p.h * 22 - 2}" rx="1.5"/>`).join("") + "</svg>";
    b.append(name);
    b.setAttribute("role", "menuitemradio"); b.setAttribute("aria-checked", shape(form) === shape(layout));
    return b;
  }));
}
$("layouts").addEventListener("beforetoggle", e => { if (e.newState === "open") drawLayouts(); });
// What a tab that is dropped here would do.
function aimAt(t, x, y) {
  const r = $("screens").getBoundingClientRect(), fx = (x - r.left) / r.width, fy = (y - r.top) / r.height;
  if (y <= $("tabs").getBoundingClientRect().bottom + 30) return null;
  const hit = boxes(layout).find(([n, b]) => !n.parts && fx >= b.x && fx < b.x + b.w && fy >= b.y && fy < b.y + b.h);
  if (!hit) return null;
  const [target, b] = hit, px = (fx - b.x) / b.w, py = (fy - b.y) / b.h;
  const [far, side] = [[px, "left"], [1 - px, "right"], [py, "top"], [1 - py, "bottom"]].sort((a, b) => a[0] - b[0])[0];
  return moved(t, target, far > .3 || target.empty ? "middle" : side);
}
let aimTimer;
function showAim(next) {
  const box = next && boxes(next).find(([n]) => n === dragged)?.[1], s = $("aim").style;
  clearTimeout(aimTimer); $("aim").hidden = !box;
  if (!box) return;
  for (const [k, v] of [["left", box.x], ["top", box.y], ["width", box.w], ["height", box.h]]) s[k] = v * 100 + "%";
  aimTimer = setTimeout(showAim, 900);        // dragover repeats: without it the mouse has left the page
}
// Before the listeners below, so that a click already works in the part that it is in.
const tabAt = el => { const s = el.closest?.(".screen"); return s && tabs.find(t => t.el === s); };
// Safari sends no pointerdown for the first click after a tab was dragged.
for (const type of ["pointerdown", "mousedown"]) document.addEventListener(type, e => {
  const t = tabAt(e.target);
  if (t && t !== active) { active?.unselect(); select(t, !touch); }
}, true);

// A tab that is not on the page goes to the first empty part, or takes the place of the active one.
const freeSpot = () => leaves().find(t => t.empty) || leaves().find(t => t === active);
function select(tab, focus = true, spot = freeSpot()) {
  if (noting) showNotes(false);
  if (tab !== finding) showFind(false);
  if (!leaves().includes(tab)) layout = spot ? swapIn(layout, spot, tab) : tab;
  active = tab; tab.alert = null;
  arrange(); save(); drawTabs();
  $("tabs").children[tabs.indexOf(tab)]?.scrollIntoView({ block: "nearest", inline: "nearest" });
  if (focus) tab.term.focus();
}
function openSession(id, focus, spot = freeSpot()) {
  let tab = tabs.find(t => t.id === id);
  if (!tab) {
    const s = sessions.find(s => s.id === id);
    tabs.push(tab = new Tab(id, s?.name || id, s?.created, boxes(layout).find(([n]) => n === spot)?.[1]));
    pinsFirst();
  }
  select(tab, focus, spot);
}
function button(text, label, fn) {
  const b = document.createElement("button");
  b.type = "button"; b.textContent = text; b.onclick = fn;
  if (label) { b.title = label; b.setAttribute("aria-label", label); }
  return b;
}
// The first click draws the tabs again, and Firefox sends no "dblclick" for a replaced button.
let lastClick = {};
function clickTab(t, e) {
  const twice = e.detail > 0 && lastClick.tab === t && e.timeStamp - lastClick.at < 500;
  lastClick = twice ? {} : { tab: t, at: e.timeStamp };
  if (twice) rename(t); else select(t);
}
// A mouse has no sideways wheel: over the tabs its wheel moves them. A sideways swipe is left to the browser.
let tabsWheelAt = 0;
$("tabs").addEventListener("wheel", e => {
  const el = $("tabs");
  if (e.ctrlKey || e.metaKey || Math.abs(e.deltaY) <= Math.abs(e.deltaX) || el.scrollWidth <= el.clientWidth) return;
  e.preventDefault();
  // Slow turns send only a few pixels: every new move goes at least a part of a tab.
  const size = Math.abs(e.deltaY) * (e.deltaMode ? 40 : 2), now = performance.now();
  el.scrollLeft += Math.sign(e.deltaY) * (now - tabsWheelAt > 120 ? Math.max(size, 80) : size);
  tabsWheelAt = now;
}, { passive: false });
// Dragging a tab: it takes the place of the one under the mouse. Near an end of the tabs they scroll, the
// closer to it the faster, so that a tab can be brought to a place that is not visible.
let landing = null;         // where it was dropped on the page
let pull = null;            // the last place of the mouse, while the tabs scroll
function placeTab(x) {
  const bar = $("tabs").getBoundingClientRect(), all = [...$("tabs").children];
  x = Math.min(Math.max(x, bar.left + 1), bar.right - 1);
  const n = all.findIndex(d => { const r = d.getBoundingClientRect(); return x >= r.left && x < r.right; }), t = tabs[n];
  if (!t || t === dragged || pins[t.name]) return;
  const r = all[n].getBoundingClientRect(), after = x > r.left + r.width / 2, el = all[tabs.indexOf(dragged)];
  tabs.splice(tabs.indexOf(dragged), 1);
  tabs.splice(tabs.indexOf(t) + after, 0, dragged);
  after ? all[n].after(el) : all[n].before(el);
}
function pullTabs(now) {
  // Browsers repeat dragover while the mouse rests. Without it the mouse has left the page.
  if (!dragged || !pull || now - pull.at > 700) { pull = null; return; }
  const el = $("tabs"), bar = el.getBoundingClientRect(), edge = Math.min(70, bar.width / 4);
  const deep = Math.min(1, Math.max(0, 1 - (pull.x - bar.left) / edge)) - Math.min(1, Math.max(0, 1 - (bar.right - pull.x) / edge));
  const before = el.scrollLeft;
  if (deep) el.scrollLeft -= Math.sign(deep) * (200 + 900 * Math.abs(deep)) * Math.min(now - pull.drawn, 50) / 1000;
  pull.drawn = now;
  if (el.scrollLeft !== before) placeTab(pull.x);
  requestAnimationFrame(pullTabs);
}
document.addEventListener("dragover", e => {
  if (!dragged) return;
  if (e.clientY > $("tabs").getBoundingClientRect().bottom + 30) {
    const next = aimAt(dragged, e.clientX, e.clientY);
    pull = null; showAim(next);
    if (next) { e.preventDefault(); e.dataTransfer.dropEffect = "move"; }
    return;
  }
  e.preventDefault(); showAim(null);
  const now = performance.now();
  if (!pull) { pull = { drawn: now }; requestAnimationFrame(pullTabs); }
  pull.x = e.clientX; pull.at = now;
  placeTab(e.clientX);
});
document.addEventListener("drop", e => { if (dragged) { e.preventDefault(); landing = [e.clientX, e.clientY]; } });
function dropTab(t) {
  const next = landing && tabs.includes(t) && aimAt(t, ...landing);
  dragged = pull = landing = null; showAim(null);
  if (next) show(next, t);
  save(); drawTabs();
}
function drawTabs() {
  if (dragged) return;      // redrawn when the drag ends
  $("tabs").replaceChildren(...tabs.map((t, i) => {
    const d = document.createElement("div");
    d.className = "tab" + (noting || !t.shown ? "" : t === active ? " on" : " shown");
    const name = button(t.name, "", e => clickTab(t, e));
    name.className = "name"; name.dir = "auto";
    // Firefox drags a button only by what is in it, not by its padding: so the text fills the button.
    const label = document.createElement("span");
    label.textContent = t.name; name.replaceChildren(label);
    name.setAttribute("role", "tab"); name.setAttribute("aria-selected", t === active);
    const x = button("×", `Close ${t.name} (the session keeps running)`, () => t.close());
    x.className = "x";
    if (pins[t.name]) { x.className = "x pin"; x.innerHTML = PIN; x.title = `Unpin ${t.name}`; x.setAttribute("aria-label", x.title); x.onclick = () => pin(t); }
    d.onmousedown = e => { if (e.button === 1) e.preventDefault(); };   // no auto-scroll
    d.onauxclick = e => { if (e.button === 1) { e.preventDefault(); if (!pins[t.name]) t.close(); } };
    for (const el of [d, t.el]) el.style.setProperty("--tab", colors[t.name] || "");
    d.oncontextmenu = e => { e.preventDefault(); pickColor(t, e.clientX, e.clientY + 8); };
    d.draggable = !pins[t.name];         // a pinned tab stays where it is, also when another one is dragged over it
    d.ondragstart = e => { dragged = t; landing = null; e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/x-webterm-tab", t.id); d.classList.add("drag"); };
    d.ondragend = () => dropTab(t);
    const state = t.alert || (t.state === "ask" ? "ask" : t.state === "busy" ? "busy" : "");
    if (state) {
      const dot = document.createElement("span"), label = { busy: "Claude is working", done: "Claude has finished", ask: "Claude needs your answer" }[state];
      dot.className = "dot " + state; dot.style.setProperty("--at", -(performance.now() % 2000) + "ms"); dot.title = label; dot.setAttribute("role", "img"); dot.setAttribute("aria-label", label);
      d.append(dot);
    }
    if (i < 9) {
      const n = document.createElement("span");
      n.className = "num"; n.textContent = i + 1; n.title = `Ctrl+${i + 1}`; n.onclick = () => select(t);
      d.append(n);
    }
    d.append(name, x);
    return d;
  }));
  drawUsage(); drawPicks();
  const waiting = tabs.filter(t => t.alert).length;
  document.title = (waiting ? `(${waiting}) ` : "") + (active ? active.name + " · WebTerm" : "WebTerm");
}
async function refresh() {
  sessions = await api("/api/sessions");
  let changed = false;
  for (const t of tabs) {
    let s = sessions.find(s => s.id === t.id && s.created === t.created);
    if (!s && (s = sessions.find(s => s.name === t.name))) {   // restored after a reboot: new id
      t.id = s.id; t.created = s.created; t.state = undefined;
    }
    if (s && s.name !== t.name) {
      if (colors[t.name]) { colors[s.name] = colors[t.name]; delete colors[t.name]; store.set("colors", colors); }
      if (pins[t.name]) { pins[s.name] = true; delete pins[t.name]; store.set("pins", pins); }
      t.name = s.name; changed = true; }
  }
  if (changed) { save(); drawTabs(); }
  drawPicks();
}
async function act(body) {
  try { const r = await api("/api/sessions", body); await refresh(); return r; }
  catch (e) { alert(e.message); }
}
async function rename(t) {
  const name = prompt("New name", t.name);
  if (!name) return;
  const r = await act({ action: "rename", id: t.id, name });
  if (r?.claude === false) toast("Only the tab was renamed: Claude Code could not take the new name now");
}
async function newSession(spot) {
  const name = prompt("Session name"), r = name && await act({ action: "new", name });
  if (r) { $("menu").hidePopover(); openSession(r.id, true, spot); }
}
async function showMenu() {
  await refresh();
  const rows = sessions.map(s => {
    const d = document.createElement("div");
    d.className = "row";
    d.append(button(s.name + (tabs.some(t => t.id === s.id) ? "  ✓" : ""), "", () => { $("menu").hidePopover(); openSession(s.id); }),
      button("End", `End session ${s.name}`, async () => {
        if (!confirm(`End "${s.name}"? Everything running in it will stop.`)) return;
        await act({ action: "kill", id: s.id });
        if (!sessions.some(x => x.id === s.id)) tabs.find(t => t.id === s.id)?.close();
        showMenu();
      }));
    d.lastChild.className = "sub";
    return d;
  });
  const add = button("+ New session", "", () => newSession());
  $("menu").replaceChildren(...rows, add);
  if (!$("menu").matches(":popover-open")) $("menu").showPopover();
}

function refit() { measure(); fitNotes(); for (const t of tabs) t.fit(); }
function resizeText(by) { fontSize = Math.max(9, Math.min(28, fontSize + by)); store.set("size", fontSize); refit(); }

function showLogin() { $("app").hidden = true; $("login").hidden = false; $("password").focus(); }
async function start() {
  await refresh();
  $("login").hidden = true; $("app").hidden = false;
  api("/api/voice").then(({ on }) => { voiceOn = on; }).catch(() => {});
  await Promise.all([document.fonts.load("14px Vazirmatn", "سلام"), loadFont(), loadCheck()]).catch(() => {});
  measure(); fitNotes();
  if (tabs.length) return refit();
  const saved = store.get("tabs", {});
  const wanted = saved.names ? saved.names.map(n => sessions.find(s => s.name === n)) : (saved.open || []).map(id => sessions.find(s => s.id === id));
  // Every tab starts in the size it will have, so that programs are not resized twice.
  const view = eachLeaf(saved.layout, n => n.empty || wanted.some(s => s?.name === n) ? n : null), places = boxes(view).filter(([n]) => !n.parts);
  for (const s of wanted) {
    if (!s || tabs.some(t => t.id === s.id)) continue;
    const place = places.find(([n]) => n === s.name) || places.find(([n]) => n === saved.active);
    tabs.push(new Tab(s.id, s.name, s.created, place?.[1]));
  }
  pinsFirst();
  layout = eachLeaf(view, n => n.empty ? n : tabs.find(t => t.name === n));
  const last = tabs.find(t => t.name === saved.active || t.id === saved.active) || tabs.at(-1);
  if (last) select(last);
  if (float.open) showNotes(true, true, false);
  if (!tabs.length) showMenu();
}

$("login").onsubmit = async e => {
  e.preventDefault(); $("login-error").textContent = "";
  try { await api("/api/login", { password: $("password").value }); $("password").value = ""; await start(); }
  catch (err) { $("login-error").textContent = err.message; }
};
setTheme(store.get("theme", "midnight"));

let font = FONTS.find(f => f.id === store.get("font", "")) || FONTS[0];
const loadFont = () => Promise.all(["", "bold "].map(w => document.fonts.load(`${w}14px ${font.id}Grid`, "سلام")));
function drawFonts() {
  document.documentElement.style.setProperty("--fa", font.id + "Grid");
  const title = document.createElement("h2");
  title.textContent = "Persian font";
  $("fonts").replaceChildren(title, ...FONTS.map(f => {
    const b = document.createElement("button"), name = document.createElement("bdi"), sub = document.createElement("span");
    b.type = "button"; b.setAttribute("role", "menuitemradio"); b.setAttribute("aria-checked", f === font);
    name.textContent = f.name; name.style.fontFamily = f.id + "Grid"; sub.textContent = f.label || f.id; sub.className = "sub";
    b.append(name, sub);
    b.onclick = async () => {
      font = f; store.set("font", f.id); drawFonts();
      await loadFont().catch(() => {});       // widths are measured, so the font must be there first
      if (font === f) { drawFonts(); refit(); notes.editor.render(); }
    };
    return b;
  }));
}
drawFonts();
// The font Dorost marks mistakes in Persian. Its 1.2 MB are loaded only when this is on.
const loadCheck = () => checking ? document.fonts.load("14px DorostGrid", "سلام") : null;
$("check").onclick = async () => {
  checking = !checking; store.set("check", checking);
  $("check").setAttribute("aria-checked", checking);
  const redraw = () => { for (const t of onPage()) { t.keys = []; t.draw(); } };
  redraw();
  if (checking) { await loadCheck().catch(() => toast("The font could not be loaded")); redraw(); }
};
$("check").setAttribute("aria-checked", checking);
// Keys that a phone keyboard does not have.
let ctrlOn = false;
function setCtrl(on) { ctrlOn = on; $("keys").querySelector("[data-ctrl]")?.setAttribute("aria-pressed", on); }
function withCtrl(d) {
  if (!ctrlOn) return d;
  setCtrl(false);
  return /^[a-z@[\\\]^_]$/i.test(d) ? String.fromCharCode(d.toUpperCase().charCodeAt(0) & 31) : d;
}
async function pasteClipboard() {
  const tab = active;
  try {
    if (!navigator.clipboard) throw new Error("This browser allows pasting only over HTTPS");
    let text;
    if (navigator.clipboard.read) {
      const items = await navigator.clipboard.read(), images = [];
      for (const item of items) {
        const type = item.types.find(t => t.startsWith("image/"));
        if (type) images.push(await item.getType(type));
      }
      if (images.length) return addImages(images);
      const item = items.find(i => i.types.includes("text/plain"));
      text = item ? await (await item.getType("text/plain")).text() : "";
    } else text = await navigator.clipboard.readText();
    if (text) tab.term.paste(text); else toast("The clipboard is empty");
  } catch (e) { toast(e.name === "NotAllowedError" ? "Allow this page to read the clipboard" : e.message); }
}
const picker = document.createElement("input");
picker.type = "file"; picker.multiple = true; picker.accept = "image/png,image/jpeg,image/gif,image/webp";
picker.onchange = () => { addImages(picker.files); picker.value = ""; };
const KEYS = [["⌨", "", "Keyboard"], ["⇧⏎", "\x1b\r", "New line"], ["📎", "", "Add an image"], ["🎤", "", "Voice typing"], ["Paste", "", "Paste text or an image"], ["Esc", "\x1b"], ["Tab", "\t"], ["⇧Tab", "\x1b[Z", "Shift+Tab"], ["Ctrl"], ["^C", "\x03", "Ctrl+C"],
  ["←", "ArrowLeft", "Left"], ["↑", "ArrowUp", "Up"], ["↓", "ArrowDown", "Down"], ["→", "ArrowRight", "Right"], ["/", "/"], ["|", "|"]];
$("keys").replaceChildren(...KEYS.map(([label, seq, title]) => {
  const b = button(label, title || label, () => {
    if (!active) return;
    if (label === "⌨") return document.activeElement === active.term.textarea && $("app").clientHeight < screen.height * 0.7
      ? active.term.textarea.blur() : active.openKeyboard();
    if (label === "📎") return picker.click();
    if (label === "🎤") return;       // voiceButton
    if (label === "Paste") return pasteClipboard();
    if (!seq) return setCtrl(!ctrlOn);
    active.term.input(seq.startsWith("Arrow") ? active.arrow(seq) : seq);
  });
  if (label === "🎤") b.dataset.voice = "";
  if (label === "Ctrl") { b.dataset.ctrl = ""; b.setAttribute("aria-pressed", false); }
  b.onpointerdown = e => e.preventDefault();     // keep the phone keyboard as it is
  return b;
}));
$("mic").onmousedown = e => e.preventDefault();      // the notes keep the cursor
$("mic").addEventListener("pointerup", () => showTools(false));
document.querySelectorAll("[data-voice]").forEach(voiceButton);
keyForm();
emojiMenu(); drawEmojiFonts();
$("correct").onclick = correctBox;
const showTools = on => { $("tools").classList.toggle("open", on); $("more").setAttribute("aria-expanded", on); };
$("more").onclick = () => showTools(!$("tools").classList.contains("open"));
document.addEventListener("pointerdown", e => { if (!e.target.closest("#tools,#more,#looks,#layouts,#emojis")) showTools(false); });
$("add").onclick = showMenu;
const showAlerts = () => $("alerts").setAttribute("aria-pressed", alerts && window.Notification?.permission === "granted");
$("alerts").onclick = async () => {
  if (alerts && window.Notification?.permission === "granted") { alerts = false; toast("Notifications are off"); }
  else {
    const answer = "Notification" in window ? await Notification.requestPermission() : "denied";
    alerts = answer === "granted";
    if (alerts) systemNotice("WebTerm", "Alerts are on. This is how they sound.", "webterm-test");
    toast(alerts ? "You'll be notified when Claude finishes or asks something" : "Notifications are blocked. Allow them for this site in the browser settings");
  }
  store.set("alerts", alerts); showAlerts(); active?.term.focus();
};
showAlerts();
window.addEventListener("focus", sawActive);
document.addEventListener("visibilitychange", sawActive);
// Pictures: paste or drop. These run before xterm.js sees the event.
document.addEventListener("paste", e => {
  if ($("app").hidden || noting || !e.clipboardData?.files.length) return;
  e.preventDefault(); e.stopImmediatePropagation(); addImages(e.clipboardData.files);
}, true);
// The sign that a file can be dropped here. Browsers do not always tell when a drag leaves the page or
// is given up, but they repeat dragover during one: so it goes when that stops, or at any key or move.
let dropTimer;
function dropSign(on, tab = active) {
  clearTimeout(dropTimer); dropTimer = 0;
  const { x, y, w, h } = tab?.place || WHOLE, pc = n => n * 100 + "%";
  if (on) $("screens").style.setProperty("--drop", [y, 1 - x - w, 1 - y - h, x].map(n => `calc(${pc(n)} + 8px)`).join(" "));
  $("screens").classList.toggle("drop", on);
  if (on) dropTimer = setTimeout(dropSign, 900, false);
}
document.addEventListener("mousemove", () => { if (dropTimer) dropSign(false); }, true);
document.addEventListener("keydown", e => {
  if (!$("screens").classList.contains("drop")) return;
  dropSign(false);
  // Esc is meant for the drag. In Claude Code it would clear the message.
  if (e.key === "Escape") { e.preventDefault(); e.stopImmediatePropagation(); }
}, true);
const hasFiles = e => !noting && e.dataTransfer?.types.includes("Files");
document.addEventListener("dragover", e => {
  if (!hasFiles(e)) return;
  e.preventDefault(); e.dataTransfer.dropEffect = "copy"; dropSign(true, tabAt(e.target) || active);
});
document.addEventListener("dragleave", e => { if (!e.relatedTarget) dropSign(false); });
document.addEventListener("drop", e => {
  dropSign(false);
  if (!hasFiles(e)) return;
  e.preventDefault();       // never let the browser open the file instead
  const t = tabAt(e.target);
  if (t && t !== active) select(t);
  if (!$("app").hidden && !noting) addImages(e.dataTransfer.files);
});
$("smaller").onclick = () => resizeText(-1);
$("bigger").onclick = () => resizeText(1);
for (const id of ["smaller", "bigger"]) $(id).onmousedown = e => e.preventDefault();      // the typing goes on where it was
$("direction").onclick = () => {
  autoRtl = !autoRtl; store.set("auto", autoRtl);
  $("direction").setAttribute("aria-checked", autoRtl);
  for (const t of onPage()) { t.keys = []; t.draw(); }
  notes.editor.render();
};
$("direction").setAttribute("aria-checked", autoRtl);
// The menu stays open, to try some. The typing goes on when it closes.
$("looks").addEventListener("toggle", e => { if (e.newState === "closed") { showTools(false); active?.term.focus(); } });
$("logout").onclick = async () => { await api("/api/logout", {}); location.reload(); };
document.addEventListener("keydown", e => {
  if ($("voice-key").open) return;
  // A choice draws its menu again, and the focus is gone: Esc must still close it, and never reach Claude.
  if (e.key === "Escape" && $("looks").matches(":popover-open")) { e.preventDefault(); e.stopPropagation(); return $("looks").hidePopover(); }
  if (e.key === "Escape" && voice) { e.preventDefault(); e.stopPropagation(); dropVoice(); return toast("Voice typing canceled", true); }
  // Fn+Ctrl with an arrow, F, C or R moves windows on a Mac. Fn makes Home, End, PageUp and PageDown of the
  // arrows, and macOS gets these keys only when the page does not take them.
  if (isMac && e.ctrlKey && !e.metaKey && (/^(Home|End|PageUp|PageDown)$/.test(e.key) ||
      e.getModifierState("Fn") && /^(Arrow.+|Key[FCR])$/.test(e.code))) return e.stopPropagation();
  // Ctrl+1 to Ctrl+9. The physical key is used, so it also works on a Persian keyboard.
  const digit = e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey && /^(?:Digit|Numpad)([1-9])$/.exec(e.code);
  if (digit && !$("app").hidden) {
    e.preventDefault(); e.stopPropagation();     // never reaches the program: Ctrl+3 would mean Esc
    const tab = tabs[digit[1] - 1];
    if (tab && tab !== active) select(tab);
    return;
  }
  if (e.ctrlKey && e.altKey && /^Arrow(Left|Right)$/.test(e.key) && tabs.length) {
    e.preventDefault(); e.stopPropagation();
    // Go through the tabs in this part of the page: what another part shows stays there.
    const free = tabs.filter(t => t === active || !t.shown), all = free.length > 1 ? free : tabs;
    return select(all[(all.indexOf(active) + (e.key === "ArrowRight" ? 1 : all.length - 1)) % all.length]);
  }
  const free = document.activeElement === document.body;
  if (active?.sel?.done && !$("notes").contains(document.activeElement) && !active.sel.track.lost && e.code === "KeyC" && !e.altKey && !e.shiftKey && (e.metaKey || e.ctrlKey && free)) {
    e.preventDefault(); e.stopPropagation(); copied = "";
    return copySelection();
  }
  if (noting) { if (document.activeElement === document.body && !e.metaKey && !e.ctrlKey && !/^(Shift|Control|Alt|Meta)$/.test(e.key)) $("note-text").focus(); return; }
  // After selecting text the focus is on the page: pass typing to the terminal.
  if (document.activeElement !== document.body || !active || e.metaKey || /^(Shift|Control|Alt|Meta)$/.test(e.key)) return;
  if (e.ctrlKey && e.key === "c" && !getSelection().isCollapsed) return;
  e.preventDefault(); getSelection().removeAllRanges(); active.term.focus();
  if (e.key.length === 1 && !e.ctrlKey && !e.altKey) active.term.input(e.key);
  else active.term.textarea.dispatchEvent(new KeyboardEvent("keydown", { key: e.key, code: e.code, keyCode: e.keyCode, ctrlKey: e.ctrlKey, altKey: e.altKey, shiftKey: e.shiftKey, bubbles: true, cancelable: true }));
}, true);
document.addEventListener("paste", e => {
  if (document.activeElement !== document.body || !active || noting) return;
  e.preventDefault(); active.term.focus(); active.term.paste(e.clipboardData.getData("text/plain"));
});
// Browsers that lay the keyboard over the page: keep the last lines above it.
if (touch && window.visualViewport) {
  const onView = () => {
    const v = visualViewport;
    if (Math.abs(v.scale - 1) > 0.02) return;
    $("app").style.height = v.height + "px"; scrollTo(0, 0);
  };
  visualViewport.addEventListener("resize", onView); visualViewport.addEventListener("scroll", onView); onView();
}
new ResizeObserver(() => { fitNotes(); for (const t of tabs) t.fit(); }).observe($("screens"));
setInterval(() => { if (!$("app").hidden && !document.hidden) refresh().catch(() => {}); }, 5000);
start().catch(showLogin);
document.addEventListener("copy", e => {   // drop the blanks that pad every terminal row
  if (document.activeElement?.closest("textarea,input") || !active?.sel && getSelection().isCollapsed) return;
  e.preventDefault();
  e.clipboardData.setData("text/plain", selectedText());
});
const selectedText = () => (active?.sel ? active.sel.text : getSelection().toString()).replace(/[\u200e\u200f]/g, "").replace(/[ \t]+$/gm, "");
// Like iTerm: selecting text in the terminal also copies it.
let copied = "";
async function copySelection() {
  const s = getSelection(), text = !active?.sel && s.isCollapsed ? "" : selectedText();
  if (!text.trim() || !active?.sel && !s.anchorNode?.parentElement?.closest(".grid")) { copied = ""; return; }
  if (text === copied) return;
  copied = text;
  // Safari allows this only right inside the mouse event, so nothing may wait before it.
  try { await navigator.clipboard.writeText(text); toast("Copied", true); }
  catch { if (document.execCommand("copy")) toast("Copied", true); else copied = ""; }
}
// Dragging selects. The browser takes the blank margin right of a Persian line for the end of
// the text, though it is the start: so keep every point of the drag on the letters.
// With Alt (Option on a Mac) held, it selects a rectangle instead of whole lines.
let drag = null;
function letterAt(tab, left, top) {
  const g = tab.grid.getBoundingClientRect(), { cols, rows } = tab.term;
  const x = Math.min(Math.max(left, g.left + 1), g.left + cols * cell.w - 1);
  const y = Math.min(Math.max(top, g.top + 1), g.top + rows * cell.h - 1);
  const p = document.caretPositionFromPoint?.(x, y), r = p ? null : document.caretRangeFromPoint?.(x, y);
  const node = p ? p.offsetNode : r?.startContainer;
  return node && tab.grid.contains(node) ? [node, p ? p.offset : r.startOffset] : null;
}
// The column of a place between two letters.
function columnOf(row, node, offset) {
  const map = row?.map || [], here = document.createRange();
  if (!map.length || !row.contains(node)) return null;
  here.setStart(node, offset);
  const m = map.find(m => m.node === node ? offset < m.at + m.len : here.comparePoint(m.node, m.at) > 0);
  return m ? m.x : map.at(-1).x + map.at(-1).w;
}
// What the browser itself has selected: a double click, or a long press on a phone.
function nativeEnds(tab) {
  const s = getSelection();
  if (tab !== active || s.isCollapsed || !s.rangeCount) return null;
  const all = s.getRangeAt(0), ends = [];
  tab.rows.forEach((row, v) => {
    if (!all.intersectsNode(row)) return;
    const inside = (row.map || []).filter(m => all.intersectsNode(m.node) &&
      (m.node !== all.startContainer || m.at >= all.startOffset) && (m.node !== all.endContainer || m.at < all.endOffset));
    if (inside.length) ends.push({ v, col: inside[0].x, seen: 0 }, { v, col: inside.at(-1).x + inside.at(-1).w, seen: 0 });
  });
  return ends.length ? [ends[0], ends.at(-1)] : null;
}
// In the message box of Claude Code the mouse goes to Claude Code. This runs before the selection below.
let field = null;
for (const type of ["mousedown", "mousemove", "mouseup"]) document.addEventListener(type, e => {
  if (type === "mousedown") {
    field = null;
    if (touch || !active || e.button || e.shiftKey || e.altKey || e.ctrlKey || e.metaKey || !e.target.closest?.(".screen") || !active.fieldDown(e)) return;
    field = active;
  } else if (!field) return;
  else if (type === "mouseup" && e.button === 0 || !(e.buttons & 1)) { field.fieldMove(e, true); field = null; }
  else field.fieldMove(e);
  e.preventDefault(); e.stopImmediatePropagation();
}, true);
// Safari and Firefox allow this only right after a click or a key: so start now, with a text that is still to come.
async function writeClipboard(coming) {
  try {
    if (window.ClipboardItem) await navigator.clipboard.write([new ClipboardItem({ "text/plain": coming.then(t => new Blob([t], { type: "text/plain" })) })]);
    else await navigator.clipboard.writeText(await coming);
  } catch {
    const text = await coming, put = e => { e.preventDefault(); e.stopImmediatePropagation(); e.clipboardData.setData("text/plain", text); };
    document.addEventListener("copy", put, true);
    const done = document.execCommand("copy");
    document.removeEventListener("copy", put, true);
    if (!done) return;
  }
  if (await coming) toast("Copied", true);
}
document.addEventListener("selectionchange", () => { if (active && !active.sel) active.paint(); });
document.addEventListener("mousedown", e => {
  drag = null;
  if (touch || !active || e.button || !e.target.closest?.(".screen")) return;
  const more = e.shiftKey && active.sel?.done;      // Shift+click moves the end of the selection
  if (!more) active.unselect();
  if (e.detail !== 1 && !more) return;
  e.preventDefault();
  getSelection().removeAllRanges();
  document.activeElement?.blur();
  const row = Math.floor((e.clientY - active.grid.getBoundingClientRect().top) / cell.h);
  drag = { tab: active, from: { v: Math.min(Math.max(row, 0), active.term.rows - 1), ...active.spot(e.clientX, e.clientY) }, x: e.clientX, y: e.clientY, block: e.altKey };
  if (more) { drag.on = true; active.sel.done = active.sel.track.done = false; active.extend(e.clientX, e.clientY); }
});
document.addEventListener("mousemove", e => {
  if (!drag) return;
  if (drag.tab !== active) { drag = null; return; }
  if (!(e.buttons & 1)) return endDrag();
  if (!drag.on && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 4) return;
  if (!drag.on) { drag.on = true; active.select(drag.from, drag.block); }
  if (!active.sel) { drag = null; return; }
  if (e.altKey) active.sel.block = true;
  drag.x = e.clientX; drag.y = e.clientY;
  active.extend(drag.x, drag.y);
});
function endDrag() {
  const tab = drag?.tab, on = drag?.on;
  drag = null;
  if (on && tab.sel) { tab.sel.text = tab.selected(); tab.sel.done = tab.sel.track.done = true; }
}
document.addEventListener("mouseup", e => {
  if (e.button) return;
  endDrag();
  const ends = !touch && active && !active.sel && nativeEnds(active);
  if (!ends) return;
  const s = active.select(ends[0], false);         // from here on it follows its text too
  s.to = ends[1]; s.text = active.selected(); s.done = s.track.done = true;
  getSelection().removeAllRanges(); active.paint();
}, true);
// On Windows and Linux, letting go of Alt would open the browser's menu.
document.addEventListener("keyup", e => { if (e.key === "Alt" && active?.sel) e.preventDefault(); }, true);
let selecting = false, selectTimer;
document.addEventListener("mousedown", e => { selecting = e.button === 0 && !!e.target.closest?.(".grid,.screen"); if (selecting) copied = ""; }, true);
document.addEventListener("mouseup", e => { if (selecting && e.button === 0) { selecting = false; copySelection(); } }, true);
// On a phone the selection changes with its handles: copy when it rests.
if (touch) document.addEventListener("selectionchange", () => { clearTimeout(selectTimer); selectTimer = setTimeout(copySelection, 600); });
