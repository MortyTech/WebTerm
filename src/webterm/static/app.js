"use strict";
const $ = id => document.getElementById(id);
const store = {
  get(k, d) { try { return JSON.parse(localStorage[k]) ?? d; } catch { return d; } },
  set(k, v) { localStorage[k] = JSON.stringify(v); },
};
let theme = THEMES[0];
let block = null;       // the rectangle selected with Alt or Option held
let fontSize = store.get("size", 14), autoRtl = store.get("auto", true);
let cell = { w: 8, h: 18 };
let tabs = [], active = null, sessions = [];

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
      b.onclick = () => { store.set("theme", t.id); $("themes").hidePopover(); setTheme(t.id); active?.term.focus(); };
      return b;
    })];
  };
  $("themes").replaceChildren(...group("Dark", false), ...group("Light", true));
}

const touch = matchMedia("(pointer:coarse)").matches;
// Letters as a person sees them: one backspace deletes one of these.
const letters = s => typeof Intl.Segmenter === "function" ? Array.from(new Intl.Segmenter().segment(s), x => x.segment) : [...s];
const PAD = "  ";     // so that a phone keyboard always has something to delete

class Tab {
  constructor(id, name, created) {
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
    this.term.attachCustomKeyEventHandler(e => this.onKey(e));
    this.term.onData(d => this.sendBytes(new TextEncoder().encode(withCtrl(d))));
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
    const { cols, rows } = this.term;
    const ws = this.ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws?id=${encodeURIComponent(this.id)}&cols=${cols}&rows=${rows}`);
    ws.binaryType = "arraybuffer";
    ws.onopen = () => { this.retry = 500; this.note(""); this.term.reset(); this.size(); };
    ws.onmessage = e => {
      if (typeof e.data !== "string") return this.term.write(new Uint8Array(e.data));
      const m = JSON.parse(e.data);
      if (m.t === "states") onStates(m.states);
    };
    ws.onclose = async e => {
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
    this.el.append(n);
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
  onRtlLine() {
    const { cursorX: x, cursorY: y } = this.term.buffer.active;
    return !!this.rows[y]?.lines?.some(([from, to]) => x >= from && x <= to);
  }
  size() { this.send({ t: "size", cols: this.term.cols, rows: this.term.rows }); }
  fit() {
    clearBlock();
    this.grid.style.fontSize = fontSize + "px";
    this.grid.style.setProperty("--h", cell.h + "px");
    const cols = Math.max(20, Math.floor((this.el.clientWidth - 16) / cell.w));
    const rows = Math.max(5, Math.floor((this.el.clientHeight - 12) / cell.h));
    if (cols !== this.term.cols || rows !== this.term.rows) { this.term.resize(cols, rows); this.size(); }
    this.keys = []; this.schedule();
  }
  // Dragging selects text; a plain click goes to the program (Claude Code's buttons).
  onMouseUp(e) {
    const down = this.down;
    this.down = null;
    if (block || !getSelection().isCollapsed) return;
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
    this.links = findLinks(lines);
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
    this.scrollBy(-(e.deltaMode ? e.deltaY * cell.h : e.deltaY), e);
  }
  // pixels > 0 goes back in the output
  scrollBy(pixels, at) {
    this.wheel += pixels;
    clearBlock();
    const g = this.grid.getBoundingClientRect();
    const col = Math.floor((at.clientX - g.left) / cell.w), row = Math.floor((at.clientY - g.top) / cell.h);
    if (this.wheelTimer) return;
    this.wheelTimer = setTimeout(() => {
      this.wheelTimer = 0;
      const lines = Math.trunc(this.wheel / cell.h);
      this.wheel -= lines * cell.h;
      if (lines) this.send({ t: "scroll", lines, col, row });
    }, 40);
  }
  onTouch(e) {
    const t = e.touches[0] || e.changedTouches[0], now = performance.now();
    if (e.type === "touchstart") {
      clearInterval(this.glide);
      this.touch = e.touches.length > 1 ? null : { x: t.clientX, y: t.clientY, lastY: t.clientY, at: now, last: now, speed: 0, moved: false };
      return;
    }
    const s = this.touch;
    if (!s) return;
    if (e.type === "touchmove") {
      if (!getSelection().isCollapsed) return;
      if (!s.moved && Math.hypot(t.clientX - s.x, t.clientY - s.y) < 8) return;
      s.moved = true;
      if (e.cancelable) e.preventDefault();
      const dy = t.clientY - s.lastY;
      s.speed = 0.6 * s.speed + 0.4 * dy / Math.max(1, now - s.last);     // pixels per ms
      s.lastY = t.clientY; s.last = now;
      this.scrollBy(dy, t);
      return;
    }
    this.touch = null;
    if (e.type === "touchcancel") return;
    if (s.moved) {
      if (now - s.last > 80 || Math.abs(s.speed) < 0.3) return;
      let speed = s.speed;                         // keep moving a little after a quick swipe
      const at = { clientX: t.clientX, clientY: t.clientY };
      this.glide = setInterval(() => {
        this.scrollBy(speed * 40, at);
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
    this.frame = requestAnimationFrame(() => { this.frame = 0; if (this === active) this.draw(); });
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
        cells.push({ c: ch, w: c.getWidth(), x, ...s });
        key += ch + "\u0001" + s.css + "\u0002";
      }
      // The cursor keeps blanks before it, so its row depends on its column.
      if (y === curY) key += "@" + curX;
      if (key === this.keys[y]) continue;
      this.keys[y] = key;
      if (block?.done && y >= block.top && y < block.bottom) clearBlock();    // the text under it changed
      this.drawRow(this.rows[y], cells, y === curY ? curX : -1, fresh);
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
    drawSelection();
  }
  drawRow(row, cells, curX, fresh) {
    row.textContent = ""; row.map = []; row.lines = [];
    const pieces = autoRtl ? splitRow(cells) : leftToRight(cells, 0, cells.length);
    for (const p of pieces) {
      if (!p.rtl) { this.spans(row, cells, p.from, p.to, row, true); continue; }
      const box = document.createElement("b"), inner = document.createElement("i");
      box.className = "rtl";
      box.style.width = cells.slice(p.from, p.to).reduce((n, x) => n + x.w, 0) * cell.w + "px";
      const last = cells[p.to - 1];
      if (p.line) row.lines.push([cells[p.from].x, last.x + last.w]);
      let end = p.to;
      while (end > p.from && cells[end - 1].c === " " && cells[end - 1].bg === last.bg && cells[end - 1].plain && cells[end - 1].x >= curX) end--;
      if (last.bg) box.style.background = last.bg;
      let free = p.from;       // blank columns before the piece, keeping a small gap
      while (free > 0 && p.from - free < 2 && cells[free - 1].c === " " && cells[free - 1].plain) free--;
      box.blank = Math.max(0, p.from - free - 0.3);
      box.words = this.spans(inner, cells, p.from, end, row, false);
      // The box paints this color in the exact height of the row; larger letters would not.
      if (last.bg) for (const w of box.words) if (w.bg === last.bg) w.node.style.background = "none";
      box.append(inner); row.append(box); fresh.push(box);
    }
  }
  // Off the grid, a span ends after each space, so that every space can have its own width.
  spans(parent, cells, from, to, row, grid) {
    const words = [];
    for (let i = from; i < to;) {
      const start = i, css = cells[i].css;
      // On the grid, wide and unusual characters get their exact cell width.
      const odd = grid && (cells[i].w > 1 || unusual(cells[i].c));
      const node = document.createTextNode("");
      let text = "";
      do { row.map.push({ x: cells[i].x, w: cells[i].w, node, at: text.length, len: cells[i].c.length }); text += cells[i++].c; }
      while (!odd && i < to && cells[i].css === css && (grid || cells[i - 1].c !== " ") && !(grid && (cells[i].w > 1 || unusual(cells[i].c))));
      node.data = text;
      const s = document.createElement("span");
      if (css) s.style.cssText = css;
      if (odd) { s.style.display = "inline-block"; s.style.width = cells[start].w * cell.w + "px"; s.style.height = "var(--h)"; s.style.verticalAlign = "top"; }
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
  close() {
    this.closed = true; clearTimeout(this.timer); this.ws.close(); this.term.dispose(); this.el.remove();
    const i = tabs.indexOf(this);
    tabs.splice(i, 1);
    if (active === this) { active = null; if (tabs.length) select(tabs[Math.min(i, tabs.length - 1)]); }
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
const watching = t => t === active && !document.hidden && document.hasFocus();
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
  if (active?.alert && watching(active)) { active.alert = null; drawTabs(); }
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
      // A phone may drop the connection while its gallery is open.
      for (let i = 0; i < 40 && tab.ws?.readyState !== 1; i++) await new Promise(done => setTimeout(done, 250));
      if (tab.ws?.readyState !== 1) throw new Error("Not connected. Try again.");
      tab.term.paste(data.path);
      tab.term.input(" ");
      toast("Image added");
    } catch (e) { return toast(e.message); }
  }
  if (tab === active) tab.term.focus();
}

function pickColor(t, x, y) {
  const set = c => { c ? colors[t.name] = c : delete colors[t.name]; store.set("colors", colors); $("colors").hidePopover(); drawTabs(); };
  $("colors").replaceChildren(...COLORS.map((c, i) => { const b = button("", "Color " + (i + 1), () => set(c)); b.style.background = c; return b; }), button("×", "No color", () => set("")));
  $("colors").style.left = Math.min(x, innerWidth - 300) + "px"; $("colors").style.top = y + "px";
  $("colors").showPopover();
}

// Closed by hand: an automatic popover would close when the right button is released.
document.addEventListener("pointerdown", e => { if (!e.target.closest("#colors") && $("colors").matches(":popover-open")) $("colors").hidePopover(); }, true);
document.addEventListener("keydown", e => {
  if (e.key !== "Escape" || !$("colors").matches(":popover-open")) return;
  e.preventDefault(); e.stopImmediatePropagation(); $("colors").hidePopover();
}, true);

const save = () => store.set("tabs", { names: tabs.map(t => t.name), active: active?.name });

function select(tab, focus = true) {
  clearBlock();
  active = tab; tab.alert = null;
  for (const t of tabs) t.el.classList.toggle("hide", t !== tab);
  tab.fit(); save(); drawTabs();
  $("tabs").children[tabs.indexOf(tab)]?.scrollIntoView({ block: "nearest", inline: "nearest" });
  if (focus) tab.term.focus();
}
function openSession(id, focus) {
  let tab = tabs.find(t => t.id === id);
  if (!tab) {
    const s = sessions.find(s => s.id === id);
    tabs.push(tab = new Tab(id, s?.name || id, s?.created));
  }
  select(tab, focus);
}
function button(text, label, fn) {
  const b = document.createElement("button");
  b.type = "button"; b.textContent = text; b.onclick = fn;
  if (label) { b.title = label; b.setAttribute("aria-label", label); }
  return b;
}
function drawTabs() {
  if (dragged) return;      // redrawn when the drag ends
  $("tabs").replaceChildren(...tabs.map((t, i) => {
    const d = document.createElement("div");
    d.className = "tab" + (t === active ? " on" : "");
    const name = button(t.name, "", () => select(t));
    name.className = "name"; name.dir = "auto";
    name.setAttribute("role", "tab"); name.setAttribute("aria-selected", t === active);
    name.ondblclick = () => rename(t);
    const x = button("×", `Close ${t.name} (the session keeps running)`, () => t.close());
    x.className = "x";
    d.onmousedown = e => { if (e.button === 1) e.preventDefault(); };   // no auto-scroll
    d.onauxclick = e => { if (e.button === 1) { e.preventDefault(); t.close(); } };
    if (colors[t.name]) d.style.setProperty("--tab", colors[t.name]);
    d.oncontextmenu = e => { e.preventDefault(); pickColor(t, e.clientX, e.clientY + 8); };
    d.draggable = true;
    d.ondragstart = e => { dragged = t; e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/x-webterm-tab", t.id); d.classList.add("drag"); };
    d.ondragover = e => {
      if (!dragged) return;
      e.preventDefault();
      if (dragged === t) return;
      const r = d.getBoundingClientRect(), after = e.clientX > r.left + r.width / 2;
      const el = $("tabs").querySelector(".drag");
      tabs.splice(tabs.indexOf(dragged), 1);
      tabs.splice(tabs.indexOf(t) + after, 0, dragged);
      after ? d.after(el) : d.before(el);
    };
    d.ondragend = () => { dragged = null; save(); drawTabs(); };
    const state = t.alert || (t.state === "ask" ? "ask" : t.state === "busy" ? "busy" : "");
    if (state) {
      const dot = document.createElement("span"), label = { busy: "Claude is working", done: "Claude has finished", ask: "Claude needs your answer" }[state];
      dot.className = "dot " + state; dot.title = label; dot.setAttribute("role", "img"); dot.setAttribute("aria-label", label);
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
      t.name = s.name; changed = true; }
  }
  if (changed) { save(); drawTabs(); }
}
async function act(body) {
  try { const r = await api("/api/sessions", body); await refresh(); return r; }
  catch (e) { alert(e.message); }
}
async function rename(t) {
  const name = prompt("New name", t.name);
  if (name) await act({ action: "rename", id: t.id, name });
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
  const add = button("+ New session", "", async () => {
    const name = prompt("Session name");
    const r = name && await act({ action: "new", name });
    if (r) { $("menu").hidePopover(); openSession(r.id); }
  });
  $("menu").replaceChildren(...rows, add);
  if (!$("menu").matches(":popover-open")) $("menu").showPopover();
}

function refit() { measure(); for (const t of tabs) t.fit(); }
function resizeText(by) { fontSize = Math.max(9, Math.min(28, fontSize + by)); store.set("size", fontSize); refit(); }

function showLogin() { $("app").hidden = true; $("login").hidden = false; $("password").focus(); }
async function start() {
  await refresh();
  $("login").hidden = true; $("app").hidden = false;
  await Promise.all([document.fonts.load("14px Vazirmatn", "سلام"), loadFont()]).catch(() => {});
  measure();
  if (tabs.length) return refit();
  const saved = store.get("tabs", {});
  const wanted = saved.names ? saved.names.map(n => sessions.find(s => s.name === n)) : (saved.open || []).map(id => sessions.find(s => s.id === id));
  for (const s of wanted) if (s) openSession(s.id);
  const last = tabs.find(t => t.name === saved.active || t.id === saved.active);
  if (last) select(last);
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
  $("fonts").replaceChildren(...FONTS.map(f => {
    const b = document.createElement("button"), name = document.createElement("bdi"), sub = document.createElement("span");
    b.type = "button"; b.setAttribute("role", "menuitemradio"); b.setAttribute("aria-checked", f === font);
    name.textContent = f.name; name.style.fontFamily = f.id + "Grid"; sub.textContent = f.label || f.id; sub.className = "sub";
    b.append(name, sub);
    b.onclick = async () => {
      font = f; store.set("font", f.id); $("fonts").hidePopover(); active?.term.focus();
      await loadFont().catch(() => {});       // widths are measured, so the font must be there first
      if (font === f) { drawFonts(); refit(); }
    };
    return b;
  }));
}
drawFonts();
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
const KEYS = [["⌨", "", "Keyboard"], ["⇧⏎", "\x1b\r", "New line"], ["📎", "", "Add an image"], ["Paste", "", "Paste text or an image"], ["Esc", "\x1b"], ["Tab", "\t"], ["⇧Tab", "\x1b[Z", "Shift+Tab"], ["Ctrl"], ["^C", "\x03", "Ctrl+C"],
  ["←", "ArrowLeft", "Left"], ["↑", "ArrowUp", "Up"], ["↓", "ArrowDown", "Down"], ["→", "ArrowRight", "Right"], ["/", "/"], ["|", "|"]];
$("keys").replaceChildren(...KEYS.map(([label, seq, title]) => {
  const b = button(label, title || label, () => {
    if (!active) return;
    if (label === "⌨") return document.activeElement === active.term.textarea && $("app").clientHeight < screen.height * 0.7
      ? active.term.textarea.blur() : active.openKeyboard();
    if (label === "📎") return picker.click();
    if (label === "Paste") return pasteClipboard();
    if (!seq) return setCtrl(!ctrlOn);
    active.term.input(seq.startsWith("Arrow") ? active.arrow(seq) : seq);
  });
  if (label === "Ctrl") { b.dataset.ctrl = ""; b.setAttribute("aria-pressed", false); }
  b.onpointerdown = e => e.preventDefault();     // keep the phone keyboard as it is
  return b;
}));
const showTools = on => { $("tools").classList.toggle("open", on); $("more").setAttribute("aria-expanded", on); };
$("more").onclick = () => showTools(!$("tools").classList.contains("open"));
document.addEventListener("pointerdown", e => { if (!e.target.closest("#tools,#more,#themes,#fonts")) showTools(false); });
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
  if ($("app").hidden || !e.clipboardData?.files.length) return;
  e.preventDefault(); e.stopImmediatePropagation(); addImages(e.clipboardData.files);
}, true);
const hasFiles = e => e.dataTransfer?.types.includes("Files");
document.addEventListener("dragover", e => {
  if (!hasFiles(e)) return;
  e.preventDefault(); e.dataTransfer.dropEffect = "copy"; $("screens").classList.add("drop");
});
document.addEventListener("dragleave", e => { if (!e.relatedTarget) $("screens").classList.remove("drop"); });
document.addEventListener("drop", e => {
  $("screens").classList.remove("drop");
  if (!hasFiles(e)) return;
  e.preventDefault();       // never let the browser open the file instead
  if (!$("app").hidden) addImages(e.dataTransfer.files);
});
$("smaller").onclick = () => resizeText(-1);
$("bigger").onclick = () => resizeText(1);
$("direction").onclick = () => {
  autoRtl = !autoRtl; store.set("auto", autoRtl);
  $("direction").setAttribute("aria-pressed", autoRtl);
  if (active) { active.keys = []; active.draw(); active.term.focus(); }
};
$("direction").setAttribute("aria-pressed", autoRtl);
$("logout").onclick = async () => { await api("/api/logout", {}); location.reload(); };
document.addEventListener("keydown", e => {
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
    return select(tabs[(tabs.indexOf(active) + (e.key === "ArrowRight" ? 1 : tabs.length - 1)) % tabs.length]);
  }
  // After selecting text the focus is on the page: pass typing to the terminal.
  if (document.activeElement !== document.body || !active || e.metaKey || /^(Shift|Control|Alt|Meta)$/.test(e.key)) return;
  if (e.ctrlKey && (e.key === "c" || e.code === "KeyC") && (block || !getSelection().isCollapsed)) {
    if (block) { e.preventDefault(); copied = ""; copySelection(); }
    return;
  }
  e.preventDefault(); clearBlock(); getSelection().removeAllRanges(); active.term.focus();
  if (e.key.length === 1 && !e.ctrlKey && !e.altKey) active.term.input(e.key);
  else active.term.textarea.dispatchEvent(new KeyboardEvent("keydown", { key: e.key, code: e.code, keyCode: e.keyCode, ctrlKey: e.ctrlKey, altKey: e.altKey, shiftKey: e.shiftKey, bubbles: true, cancelable: true }));
}, true);
document.addEventListener("paste", e => {
  if (document.activeElement !== document.body || !active) return;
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
new ResizeObserver(() => { for (const t of tabs) t.fit(); }).observe($("screens"));
setInterval(() => { if (!$("app").hidden && !document.hidden) refresh().catch(() => {}); }, 5000);
start().catch(showLogin);
document.addEventListener("copy", e => {   // drop the blanks that pad every terminal row
  if (document.activeElement?.closest("textarea,input") || !block && getSelection().isCollapsed) return;
  e.preventDefault();
  e.clipboardData.setData("text/plain", selectedText());
});
const selectedText = () => (block ? block.text : getSelection().toString()).replace(/[ \t]+$/gm, "");
// Like iTerm: selecting text in the terminal also copies it.
let copied = "";
async function copySelection() {
  const s = getSelection(), text = !block && s.isCollapsed ? "" : selectedText();
  if (!text.trim() || !block && !s.anchorNode?.parentElement?.closest(".grid")) { copied = ""; return; }
  if (text === copied) return;
  copied = text;
  // Safari allows this only right inside the mouse event, so nothing may wait before it.
  try { await navigator.clipboard.writeText(text); toast("Copied", true); }
  catch { if (document.execCommand("copy")) toast("Copied", true); else copied = ""; }
}
// Dragging selects. The browser takes the blank margin right of a Persian line for the end of
// the text, though it is the start: so keep every point of the drag on the letters.
let drag = null;
function letterAt(e) {
  const g = active.grid.getBoundingClientRect(), { cols, rows } = active.term;
  const x = Math.min(Math.max(e.clientX, g.left + 1), g.left + cols * cell.w - 1);
  const y = Math.min(Math.max(e.clientY, g.top + 1), g.top + rows * cell.h - 1);
  const p = document.caretPositionFromPoint?.(x, y), r = p ? null : document.caretRangeFromPoint?.(x, y);
  const node = p ? p.offsetNode : r?.startContainer;
  return node && active.grid.contains(node) ? [node, p ? p.offset : r.startOffset] : null;
}
// The browser paints a selection as high as each font, so Persian would stand out from English.
// Its own color is off (see app.css): paint bars in the exact height of the rows instead.
let bars = [];
function drawSelection() {
  const s = getSelection(), fresh = [];
  if (active && !s.isCollapsed && s.rangeCount) {
    const all = s.getRangeAt(0), part = document.createRange(), g = active.grid.getBoundingClientRect();
    const chosen = active.rows.map((row, y) => [row, y]).filter(([row]) => all.intersectsNode(row));
    for (const [row, y] of chosen) {
      let runs = [];
      if (y > chosen[0][1] && y < chosen.at(-1)[1]) runs = [[0, active.term.cols * cell.w]];
      else {
        for (const node of new Set((row.map || []).map(m => m.node))) {
          if (!all.intersectsNode(node)) continue;
          part.setStart(node, node === all.startContainer ? all.startOffset : 0);
          part.setEnd(node, node === all.endContainer ? all.endOffset : node.length);
          if (!part.collapsed) for (const q of part.getClientRects()) if (q.width) runs.push([q.left - g.left, q.right - g.left]);
        }
        runs = runs.sort((a, b) => a[0] - b[0]).reduce((done, r) => {
          const last = done.at(-1);
          if (last && r[0] <= last[1] + 3) last[1] = Math.max(last[1], r[1]); else done.push(r);
          return done;
        }, []);
      }
      for (const [left, right] of runs) {
        const bar = document.createElement("div");
        bar.className = "block bar";
        bar.style.cssText = `left:${left}px;top:${y * cell.h}px;width:${right - left}px;height:${cell.h}px`;
        fresh.push(bar);
      }
    }
  }
  for (const bar of bars) bar.remove();
  bars = fresh;
  if (bars.length) active.grid.append(...bars);
}
document.addEventListener("selectionchange", drawSelection);
// With Alt (Option on a Mac) held, dragging selects a rectangle instead of whole lines.
function clearBlock() { block?.el.remove(); block = null; }
function drawBlock(x, y) {
  const g = active.grid.getBoundingClientRect(), { cols, rows } = active.term;
  const col = x => Math.min(Math.max(Math.round((x - g.left) / cell.w), 0), cols);
  const row = y => Math.min(Math.max(Math.floor((y - g.top) / cell.h), 0), rows - 1);
  const [left, right] = [col(drag.x), col(x)].sort((a, b) => a - b), [top, last] = [row(drag.y), row(y)].sort((a, b) => a - b);
  if (!block) {
    getSelection().removeAllRanges();
    block = { el: document.createElement("div"), text: "" };
    block.el.className = "block"; active.grid.append(block.el);
  }
  Object.assign(block, { left, right, top, bottom: last + 1 });
  block.el.style.cssText = `left:${left * cell.w}px;top:${top * cell.h}px;width:${(right - left) * cell.w}px;height:${(last + 1 - top) * cell.h}px`;
}
// The letters seen inside the rectangle. Persian letters are not drawn in their own columns,
// so the middle of each letter on the screen decides.
function blockText() {
  const g = active.grid.getBoundingClientRect(), from = g.left + block.left * cell.w, to = g.left + block.right * cell.w;
  const range = document.createRange();
  return active.rows.slice(block.top, block.bottom).map(row => {
    let line = "", before = null;
    for (const m of row.map || []) {
      range.setStart(m.node, m.at); range.setEnd(m.node, m.at + m.len);
      const q = range.getBoundingClientRect(), middle = (q.left + q.right) / 2;
      if (middle <= from || middle >= to) { before = null; continue; }
      // Blanks at the end of a Persian cell are not drawn: put them back.
      if (before) line += " ".repeat(Math.max(0, m.x - before.x - before.w));
      line += m.node.data.substr(m.at, m.len); before = m;
    }
    return line;
  }).join("\n");
}
document.addEventListener("mousedown", e => {
  drag = null;
  if (!e.button) clearBlock();
  if (touch || !active || e.button || e.detail !== 1 || e.shiftKey || !e.target.closest?.(".screen")) return;
  const from = letterAt(e);
  if (!from && !e.altKey) return;
  e.preventDefault();
  getSelection().removeAllRanges();
  document.activeElement?.blur();
  drag = { from, x: e.clientX, y: e.clientY, block: e.altKey };
});
document.addEventListener("mousemove", e => {
  if (!drag) return;
  if (!(e.buttons & 1)) { drag = null; return; }
  if (!drag.on && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 4) return;
  if (drag.block ||= e.altKey) { drag.on = true; return drawBlock(e.clientX, e.clientY); }
  const to = drag.from[0].isConnected && letterAt(e);
  if (to) { drag.on = true; getSelection().setBaseAndExtent(...drag.from, ...to); }
});
document.addEventListener("mouseup", () => {
  drag = null;
  if (block && !block.done) { block.text = blockText(); block.done = true; }
}, true);
// On Windows and Linux, letting go of Alt would open the browser's menu.
document.addEventListener("keyup", e => { if (e.key === "Alt" && block) e.preventDefault(); }, true);
let selecting = false, selectTimer;
document.addEventListener("mousedown", e => { selecting = e.button === 0 && !!e.target.closest?.(".grid,.screen"); if (selecting) copied = ""; }, true);
document.addEventListener("mouseup", e => { if (selecting && e.button === 0) { selecting = false; copySelection(); } }, true);
// On a phone the selection changes with its handles: copy when it rests.
if (touch) document.addEventListener("selectionchange", () => { clearTimeout(selectTimer); selectTimer = setTimeout(copySelection, 600); });
