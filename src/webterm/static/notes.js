"use strict";
// Text that is struck out stands as ~~text~~ in the file, like in Markdown. The editor has the text without
// these signs, and beside every line its strikes: a string of the same length with a 1 for each struck letter.
function readStrikes(line) {
  let text = "", struck = "", at = 0;
  const add = (part, bit) => { text += part; struck += bit.repeat(part.length); };
  for (const m of line.matchAll(/~~(?=[^\s~])(.*?[^\s~])~~/g)) { add(line.slice(at, m.index), "0"); add(m[1], "1"); at = m.index + m[0].length; }
  add(line.slice(at), "0");
  return [text, struck];
}
function writeStrikes(text, struck) {
  let out = "", at = 0;
  for (const m of struck.matchAll(/1+/g)) {
    const part = text.slice(m.index, m.index + m[0].length), inner = part.replace(/^[\s~]+|[\s~]+$/g, "");
    out += text.slice(at, m.index) + (inner ? part.replace(inner, () => `~~${inner}~~`) : part);
    at = m.index + part.length;
  }
  out += text.slice(at);
  return readStrikes(out)[0] === text ? out : text;       // never lose a letter, for example when the text itself has ~~
}
// The editor of the notes. The text is an array of lines, and every line is one <div> with its own
// direction, chosen like a line of the terminal. The browser only shows it and moves the cursor: every
// change is made here, so that the text on the page is always exactly the text that is saved.
class NoteEditor {
  constructor(el, { rtl, changed }) {
    this.el = el; this.rtl = rtl; this.changed = changed;
    this.lines = [""]; this.struck = [""]; this.done = []; this.undone = [];
    el.contentEditable = "true"; el.spellcheck = false;
    el.addEventListener("beforeinput", e => this.input(e));
    el.addEventListener("input", () => { if (!this.composing) this.sync(true); else this.sync(false); });
    el.addEventListener("compositionstart", () => { this.composing = true; });
    el.addEventListener("compositionend", () => setTimeout(() => { this.composing = false; this.sync(true); }));
    el.addEventListener("keydown", e => this.key(e));
    el.addEventListener("paste", e => { e.preventDefault(); e.stopPropagation(); this.replace(e.clipboardData.getData("text/plain")); });
    for (const type of ["copy", "cut"]) el.addEventListener(type, e => {
      e.preventDefault(); e.stopPropagation();
      const s = this.selection(), text = s && this.slice(s.a, s.b);
      if (!text) return;
      e.clipboardData.setData("text/plain", text);
      if (type === "cut") this.replace("");
    });
    el.addEventListener("dragstart", e => e.preventDefault());
    // The browser marks each font in its own height: uneven, and over the line above. So the selection is drawn
    // here, in whole lines, like in the terminal.
    this.marks = document.createElement("div"); el.after(this.marks);
    const paint = () => this.repaint();
    document.addEventListener("selectionchange", paint);
    el.parentNode.addEventListener("scroll", paint, { passive: true });
    new ResizeObserver(paint).observe(el);
    document.fonts?.addEventListener?.("loadingdone", () => { for (const c of el.querySelectorAll(".cell")) c.classList.add("new"); paint(); });
    // Pressing on selected text starts a new selection. The browser would start to drag the text away.
    el.addEventListener("mousedown", e => { if (e.button === 0 && e.detail === 1 && !e.shiftKey) getSelection().removeAllRanges(); });
    this.render();
  }
  repaint() { this.frame ||= requestAnimationFrame(() => { this.frame = 0; this.paint(); }); }
  // Persian letters are not monospaced: a text that is too wide for its columns first
  // uses the blank ones on its left, then it is made a little smaller.
  fit() {
    if (!this.el.clientWidth) return;
    const todo = [...this.el.querySelectorAll(".cell.new")].map(box => {
      const r = document.createRange(), text = box.textContent.trimEnd().length, walk = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
      let node, left = text;
      while ((node = walk.nextNode()) && left > node.length) left -= node.length;
      r.setStart(box, 0); r.setEnd(node || box, node ? left : 0);
      const all = [...r.getClientRects()], size = parseFloat(box.style.fontSize) || 1;
      return [box, (Math.max(...all.map(q => q.right)) - Math.min(...all.map(q => q.left))) / size, box.getBoundingClientRect()];
    });
    for (const [box, wide, { width }] of todo) {
      // In em of its own size, so the box keeps its columns.
      const room = width + box.dataset.free * parseFloat(getComputedStyle(box.parentNode).fontSize);
      const size = wide > room + .5 ? Math.floor(room / wide * 1000) / 1000 : 1;
      box.style.fontSize = size < 1 ? size + "em" : ""; box.style.width = box.dataset.em / size + "em";
      box.classList.remove("new");
    }
  }
  paint() {
    this.fit();
    const bars = [], s = getSelection(), page = this.el.parentNode, r = s.rangeCount && !s.isCollapsed && s.getRangeAt(0);
    const { a, b } = r && this.el.clientHeight && this.el.contains(r.commonAncestorContainer) && this.selection() || {};
    if (a && b) {
      const o = page.getBoundingClientRect(), h = parseFloat(getComputedStyle(this.el).lineHeight), divs = this.el.children;
      const left0 = o.left - page.scrollLeft, top0 = o.top - page.scrollTop;
      // Only what is on the screen, and a little more.
      let low = a.line, high = b.line;
      while (low < high) { const n = (low + high) >> 1; if (divs[n].getBoundingClientRect().bottom < o.top - h * 5) low = n + 1; else high = n; }
      for (let n = low; n <= b.line; n++) {
        const box = divs[n].getBoundingClientRect(), rows = [];
        if (box.top > o.bottom + h * 5) break;
        const add = (row, left, right) => {
          const near = (rows[row] ||= []).find(q => left <= q[1] + 1 && right >= q[0] - 1);
          if (near) { near[0] = Math.min(near[0], left); near[1] = Math.max(near[1], right); } else rows[row].push([left, right]);
        };
        if (!this.lines[n]) { if (n < b.line) divs[n].dir === "rtl" ? add(0, box.right - h / 2, box.right) : add(0, box.left, box.left + h / 2); }
        else {
          const part = document.createRange();
          part.selectNodeContents(divs[n]);
          if (n === a.line) part.setStart(...this.point(a));
          if (n === b.line) part.setEnd(...this.point(b));
          const last = Math.round(box.height / h) - 1;
          for (const q of [...part.getClientRects()].sort((x, y) => x.left - y.left)) {
            const left = Math.max(q.left, box.left), right = Math.min(q.right, box.right);
            if (right > left) add(Math.max(0, Math.min(last, Math.floor(((q.top + q.bottom) / 2 - box.top) / h))), left, right);
          }
        }
        rows.forEach((list, row) => { for (const [left, right] of list) {
          const bar = document.createElement("div");
          bar.className = "bar";
          bar.style.cssText = `left:${left - left0}px;top:${box.top - top0 + row * h}px;width:${right - left}px;height:${h}px`;
          bars.push(bar);
        } });
      }
    }
    this.marks.replaceChildren(...bars);
  }
  get text() { return this.lines.map((t, n) => writeStrikes(t, this.struck[n])).join("\n"); }      // as in the file
  // From the server: keeps the cursor where it was, as far as possible.
  set(text) {
    const s = document.activeElement === this.el && this.selection();
    const read = text.split("\n").map(readStrikes);
    this.lines = read.map(r => r[0]); this.struck = read.map(r => r[1]); this.done = []; this.undone = [];
    this.render();
    if (s) this.caret(s.b);
  }
  render() { this.kinds = lineKinds(this.lines); this.el.replaceChildren(...this.lines.map(() => document.createElement("div"))); this.lines.forEach((_, n) => this.draw(n)); this.mark(); }
  mark() { this.el.classList.toggle("empty", this.lines.length === 1 && !this.lines[0]); }
  draw(n) {
    const div = this.el.children[n], text = this.lines[n], rtl = this.rtl();
    // An empty line goes on in the direction of the one before it.
    div.dir = !rtl ? "ltr" : text.trim() ? (isRtl(text) && !SHELL.test(text) ? "rtl" : "ltr") : this.el.children[n - 1]?.dir || "ltr";
    const kind = this.kinds[n];
    div.className = kind ? "line" : "";
    const piece = (from, to) => [...this.struck[n].slice(from, to).matchAll(/0+|1+/g)].map(m => {
      const part = text.slice(from + m.index, from + m.index + m[0].length);
      if (m[0][0] === "0") return part;
      const s = document.createElement("s");
      s.textContent = part;
      return s;
    });
    const sentence = (start, end) => {
      const parts = [];
      let at = start;
      for (const { from, to } of ltrRuns(text.slice(start, end).split(""))) {
        if (start + from > at) parts.push(...piece(at, start + from));
        const run = document.createElement("span");
        run.dir = "ltr"; run.append(...piece(start + from, start + to)); parts.push(run); at = start + to;
      }
      return at < end ? [...parts, ...piece(at, end)] : parts;
    };
    if (kind) { div.dir = "ltr"; div.replaceChildren(...this.columns(text, kind, piece, sentence)); this.repaint(); return; }
    div.replaceChildren(...(text ? div.dir === "rtl" ? sentence(0, text.length) : piece(0, text.length) : [document.createElement("br")]));
  }
  // A line of a table or a drawing, as the terminal shows it: every part stays in its own columns.
  columns(text, kind, piece, sentence) {
    const cells = textCells(text), out = [], at = n => cells[n]?.at ?? text.length, em = cell.w / fontSize;
    const box = (from, to, nodes, name) => {
      const b = document.createElement("span"), width = cells.slice(from, to).reduce((n, x) => n + x.w, 0) * em;
      b.className = name; b.dataset.em = width; b.style.width = width + "em"; b.append(...nodes); out.push(b);
      return b;
    };
    for (const { from, to, rtl } of this.rtl() ? splitRow(cells, false, false, !/[│┃║]/.test(text), null, kind === "drawing") : leftToRight(cells, 0, cells.length)) {
      if (rtl) {
        const b = box(from, to, sentence(at(from), at(to)), "cell new");
        let free = from;
        while (free > 0 && from - free < 2 && cells[free - 1].c === " ") free--;
        b.dir = "rtl"; b.dataset.free = Math.max(0, from - free - .3) * em;
        continue;
      }
      for (let i = from, start; i < to;) {
        start = i;
        const odd = n => cells[n].w !== 1 && text[at(n)] !== "\t" || unusual(cells[n].c);
        if (odd(i)) {
          const b = box(i, ++i, piece(at(start), at(i)), "sign-box");
          if (boxScale !== 1 && /[\u2500-\u259f]/.test(cells[start].c)) { b.style.width = em / boxScale + "em"; b.style.marginRight = em - em / boxScale + "em"; b.style.transform = `scaleX(${boxScale})`; }
          continue;
        }
        while (i < to && !odd(i)) i++;
        out.push(...piece(at(start), at(i)));
      }
    }
    return out;
  }
  // Places are { line, col }.
  place(node, offset) {
    if (node === this.el) {
      if (offset < this.lines.length) return { line: offset, col: 0 };
      return { line: this.lines.length - 1, col: this.lines.at(-1).length };
    }
    let div = node;
    while (div && div.parentNode !== this.el) div = div.parentNode;
    if (!div) return null;
    const line = [...this.el.children].indexOf(div), r = document.createRange();
    r.setStart(div, 0); r.setEnd(node, offset);
    return { line, col: Math.min(r.toString().length, this.lines[line].length) };
  }
  selection() {
    const s = getSelection();
    if (!s.rangeCount) return null;
    const r = s.getRangeAt(0), a = this.place(r.startContainer, r.startOffset), b = this.place(r.endContainer, r.endOffset);
    return a && b && { a, b };
  }
  // The place on the page: [node, offset].
  point({ line, col }) {
    const div = this.el.children[line], walk = document.createTreeWalker(div, NodeFilter.SHOW_TEXT);
    let node, left = col;
    while ((node = walk.nextNode()) && left > node.length) left -= node.length;
    return [node || div, node ? left : 0];
  }
  caret({ line, col }) {
    line = Math.min(line, this.lines.length - 1); col = Math.min(col, this.lines[line].length);
    getSelection().collapse(...this.point({ line, col }));
    if (!this.kinds[line]) return this.el.children[line].scrollIntoView({ block: "nearest" });
    // A table can be wider than the page: sideways only as far as the cursor needs it.
    const page = this.el.parentNode, view = page.getBoundingClientRect(), row = this.el.children[line].getBoundingClientRect(), r = document.createRange();
    const [node, at] = this.point({ line, col: Math.max(1, col) });
    r.setStart(node, Math.max(0, at - 1)); r.setEnd(node, at);
    const q = r.getBoundingClientRect(), by = (low, high, from, to) => low < from ? low - from : high > to ? high - to : 0;
    page.scrollBy(by(q.left - 40, q.right + 40, view.left, view.right), by(row.top, row.bottom, view.top, view.bottom));
  }
  slice(a, b, of = this.lines) {
    if (a.line === b.line) return of[a.line].slice(a.col, b.col);
    return [of[a.line].slice(a.col), ...of.slice(a.line + 1, b.line), of[b.line].slice(0, b.col)].join("\n");
  }
  after(a, text) {
    const parts = text.split("\n");
    return { line: a.line + parts.length - 1, col: (parts.length === 1 ? a.col : 0) + parts.at(-1).length };
  }
  // The strikes of new text: it is struck only in the middle of struck text, not when it goes on after it.
  strikes(text, before, after) { return text.replace(/[^\n]/g, before === "1" && after === "1" ? "1" : "0"); }
  // Puts text with its strikes in the place of what is between a and b.
  change(a, b, text, struck) {
    const put = (of, part) => (of[a.line].slice(0, a.col) + part + of[b.line].slice(b.col)).split("\n");
    const fresh = put(this.lines, text);
    this.struck.splice(a.line, b.line - a.line + 1, ...put(this.struck, struck));
    const old = [...this.el.children].slice(a.line, b.line + 1), divs = fresh.map((_, n) => old[n] || document.createElement("div"));
    old.slice(fresh.length).forEach(d => d.remove());
    if (fresh.length > old.length) old.at(-1).after(...divs.slice(old.length));
    this.lines.splice(a.line, b.line - a.line + 1, ...fresh);
    const was = this.kinds;
    was.splice(a.line, b.line - a.line + 1, ...fresh.map(() => null));
    this.kinds = lineKinds(this.lines);
    this.kinds.forEach((kind, n) => { if (was[n] !== null && was[n] !== kind) this.draw(n); });       // a table that became whole
    let n = a.line;
    for (; n < a.line + fresh.length; n++) this.draw(n);
    for (; n < this.lines.length && !this.lines[n].trim(); n++) this.draw(n);
    this.mark();
  }
  // A change by the person: can be undone.
  replace(text, range = this.selection(), struck) {
    if (!range) return;
    text = text.replace(/\r\n?/g, "\n");
    const { a, b } = range, removed = this.slice(a, b), was = this.slice(a, b, this.struck);
    if (!text && !removed) return;
    struck ??= this.strikes(text, this.struck[a.line][a.col - 1], this.struck[b.line][b.col]);
    this.change(a, b, text, struck);
    this.remember(a, removed, text, was, struck);
    this.caret(this.after(a, text));
    this.changed();
  }
  // was and struck: the strikes of the removed and of the new text.
  remember(a, removed, text, was, struck) {
    const last = this.done.at(-1), now = performance.now(), end = last && this.after(last.a, last.text);
    this.undone = [];
    // Letters of one word are undone together.
    if (last && now - last.at < 1500 && !removed && !last.removed && /^\S$/.test(text) && end.line === a.line && end.col === a.col) { last.text += text; last.struck += struck; last.at = now; return; }
    this.done.push({ a, removed, text, was, struck, at: now });
    if (this.done.length > 500) this.done.shift();
  }
  undo(back = true) {
    const step = (back ? this.done : this.undone).pop();
    if (!step) return;
    const [out, into, struck] = back ? [step.text, step.removed, step.was] : [step.removed, step.text, step.struck];
    this.change(step.a, this.after(step.a, out), into, struck);
    (back ? this.undone : this.done).push({ ...step, at: 0 });
    this.caret(this.after(step.a, into));
    this.changed();
  }
  // Strikes the selected text out, or the line of the cursor. When all of it is struck, takes that away.
  strike() {
    const s = this.selection();
    if (!s) return;
    const none = s.a.line === s.b.line && s.a.col === s.b.col, { line } = s.a;
    const { a, b } = none ? { a: { line, col: 0 }, b: { line, col: this.lines[line].length } } : s;
    const text = this.slice(a, b), was = this.slice(a, b, this.struck);
    if (!text.trim()) return;
    const bit = [...was].some((c, n) => c === "0" && /\S/.test(text[n])) ? "1" : "0";
    // Not the blanks at the ends of a line.
    this.replace(text, { a, b }, text.split("\n").map(t => { const [m] = t.match(/\S(.*\S)?/) || [""], at = t.indexOf(m); return "0".repeat(at) + bit.repeat(m.length) + "0".repeat(t.length - at - m.length); }).join("\n"));
    getSelection().setBaseAndExtent(...this.point(s.a), ...this.point(s.b));
    this.repaint();
  }
  // Tab puts a tab at the cursor, or before every selected line. Shift+Tab takes one away from the start.
  tab(back) {
    const s = this.selection();
    if (!s) return;
    const { a, b } = s;
    if (!back && a.line === b.line) return this.replace("\t", s);
    const last = b.line > a.line && !b.col ? b.line - 1 : b.line;      // the selection ends before this line
    const old = this.lines.slice(a.line, last + 1), fresh = old.map(t => back ? t.replace(/^(\t| {1,4})/, "") : t && "\t" + t);
    if (fresh.join("\n") === old.join("\n")) return;
    this.replace(fresh.join("\n"), { a: { line: a.line, col: 0 }, b: { line: last, col: old.at(-1).length } },
      this.struck.slice(a.line, last + 1).map((s, n) => back ? s.slice(old[n].length - fresh[n].length) : s && "0" + s).join("\n"));
    const moved = p => p.line > last ? p : { line: p.line, col: p.col && Math.max(0, p.col + fresh[p.line - a.line].length - old[p.line - a.line].length) };
    getSelection().setBaseAndExtent(...this.point(moved(a)), ...this.point(moved(b)));
  }
  key(e) {
    if (e.key === "Tab" && !e.ctrlKey && !e.metaKey && !e.altKey && !e.isComposing) { e.preventDefault(); return this.tab(e.shiftKey); }
    if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
    if (e.code === "KeyX" && e.shiftKey) { e.preventDefault(); return this.strike(); }
    if (e.code === "KeyZ" || e.code === "KeyY" && !e.metaKey) { e.preventDefault(); this.undo(e.code === "KeyZ" && !e.shiftKey); }
  }
  input(e) {
    const type = e.inputType;
    // Phone keyboards and input methods change the page themselves: sync() reads the result.
    if (this.composing || e.isComposing || !e.cancelable || /Composition/.test(type)) return;
    e.preventDefault();
    if (type === "historyUndo" || type === "historyRedo") return this.undo(type === "historyUndo");
    if (type === "formatStrikeThrough") return this.strike();
    const t = e.getTargetRanges?.()[0], a = t && this.place(t.startContainer, t.startOffset), b = t && this.place(t.endContainer, t.endOffset);
    const range = a && b ? { a, b } : this.selection();
    if (type.startsWith("delete")) return this.replace("", range);
    if (type === "insertParagraph" || type === "insertLineBreak") return this.replace("\n", range);
    if (type.startsWith("insert")) this.replace(e.data ?? e.dataTransfer?.getData("text/plain") ?? "", range);
  }
  // Takes over what the browser itself changed on the page.
  sync(draw) {
    const seen = [...this.el.childNodes].flatMap(n => n.textContent.split("\n")), now = (seen.length ? seen : [""]).join("\n"), was = this.lines.join("\n");
    if (now !== was) {
      let start = 0, end = 0;
      while (start < was.length && was[start] === now[start]) start++;
      while (end < was.length - start && end < now.length - start && was.at(-1 - end) === now.at(-1 - end)) end++;
      const before = was.slice(0, start).split("\n");
      const all = this.struck.join("\n"), stop = was.length - end, fresh = now.slice(start, now.length - end), struck = this.strikes(fresh, all[start - 1], all[stop]);
      this.remember({ line: before.length - 1, col: before.at(-1).length }, was.slice(start, stop), fresh, all.slice(start, stop), struck);
      this.struck = (all.slice(0, start) + struck + all.slice(stop)).split("\n");
      this.lines = now.split("\n");
      this.changed();
    }
    if (!draw) return this.mark();
    const s = this.selection();
    this.render();
    if (s) this.caret(s.b);
  }
}
// Loads and saves. Nothing typed may get lost: a text that is not saved yet also stays in the browser.
class Notes {
  constructor(el, { rtl, status, store, message }) {
    this.status = status; this.store = store; this.message = message;
    // Every window has its own unsaved text; the name lives as long as the window, also after a reload.
    try { this.id = sessionStorage.notesPage ||= Math.random().toString(36).slice(2); } catch { this.id = "page"; }
    this.editor = new NoteEditor(el, { rtl, changed: () => this.edited() });
  }
  async request(body) {
    const r = await fetch("/api/notes", body && { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const data = await r.json().catch(() => ({}));
    if (!r.ok && r.status !== 409) throw new Error(data.error || "The notes can't be reached");
    return { conflict: r.status === 409, ...data };
  }
  async load() {
    if (this.dirty || this.busy) return;
    this.busy = true;
    try {
      const now = await this.request();
      if (this.dirty) return this.version ??= now.version;
      const drafts = this.version ? [] : this.unsaved().filter(text => text.text !== now.text);
      if (this.version !== now.version) this.editor.set(now.text);
      this.version = now.version;
      this.status("");
      if (drafts.length) {
        this.editor.set(drafts.reduce((text, d) => d.base === now.version && text === now.text ? d.text : this.both(d.text, text), now.text));
        this.edited();
      }
    } finally { this.busy = false; }
  }
  keep(draft) {
    const drafts = this.store.get("notes-drafts", {});
    if (draft) drafts[this.id] = { ...draft, at: Date.now() }; else delete drafts[this.id];
    try { this.store.set("notes-drafts", drafts); } catch {}       // the browser has no room for it
  }
  // What this window did not save, and what windows left that are gone: an open one writes again all the time.
  unsaved() {
    const drafts = this.store.get("notes-drafts", {}), mine = Object.keys(drafts).filter(id => id === this.id || Date.now() - drafts[id].at > 180000);
    const found = mine.map(id => drafts[id]);
    if (found.length) { mine.forEach(id => delete drafts[id]); this.store.set("notes-drafts", drafts); }
    return found;
  }
  both(mine, theirs) {
    this.message("The notes were changed on two pages. Both texts are kept.");
    return `${mine}\n\n──── from the other page ────\n${theirs}`;
  }
  edited() {
    this.dirty = true; this.status("Saving…");
    this.keep({ text: this.editor.text, base: this.version });
    clearTimeout(this.timer); this.timer = setTimeout(() => this.save(), 500);
  }
  async save() {
    if (!this.dirty || !this.version) return;
    if (this.busy) { this.timer = setTimeout(() => this.save(), 200); return; }
    clearTimeout(this.timer);
    this.busy = true;
    const text = this.editor.text;
    try {
      const r = await this.request({ text, base: this.version });
      this.version = r.version;
      if (r.conflict) { this.editor.set(this.both(this.editor.text, r.text)); this.edited(); }
      else if (this.editor.text === text) { this.dirty = false; this.keep(null); this.status("Saved"); }
      else this.edited();
    } catch (e) { this.keep({ text: this.editor.text, base: this.version }); this.status(`Not saved yet, trying again… ${e.message || ""}`); this.timer = setTimeout(() => this.save(), 3000); }
    finally { this.busy = false; }
  }
}
if (typeof module !== "undefined") module.exports = { NoteEditor, Notes, readStrikes, writeStrikes };
