"use strict";
// The editor of the notes. The text is an array of lines, and every line is one <div> with its own
// direction, chosen like a line of the terminal. The browser only shows it and moves the cursor: every
// change is made here, so that the text on the page is always exactly the text that is saved.
class NoteEditor {
  constructor(el, { rtl, changed }) {
    this.el = el; this.rtl = rtl; this.changed = changed;
    this.lines = [""]; this.done = []; this.undone = [];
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
    document.fonts?.addEventListener?.("loadingdone", paint);
    // Pressing on selected text starts a new selection. The browser would start to drag the text away.
    el.addEventListener("mousedown", e => { if (e.button === 0 && e.detail === 1 && !e.shiftKey) getSelection().removeAllRanges(); });
    this.render();
  }
  repaint() { this.frame ||= requestAnimationFrame(() => { this.frame = 0; this.paint(); }); }
  paint() {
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
  get text() { return this.lines.join("\n"); }
  // From the server: keeps the cursor where it was, as far as possible.
  set(text) {
    const s = document.activeElement === this.el && this.selection();
    this.lines = text.split("\n"); this.done = []; this.undone = [];
    this.render();
    if (s) this.caret(s.b);
  }
  render() { this.el.replaceChildren(...this.lines.map(() => document.createElement("div"))); this.lines.forEach((_, n) => this.draw(n)); this.mark(); }
  mark() { this.el.classList.toggle("empty", this.lines.length === 1 && !this.lines[0]); }
  draw(n) {
    const div = this.el.children[n], text = this.lines[n], rtl = this.rtl();
    // An empty line goes on in the direction of the one before it.
    div.dir = !rtl ? "ltr" : text.trim() ? (isRtl(text) && !SHELL.test(text) ? "rtl" : "ltr") : this.el.children[n - 1]?.dir || "ltr";
    const parts = [];
    let at = 0;
    if (div.dir === "rtl") for (const { from, to } of ltrRuns(text.split(""))) {
      if (from > at) parts.push(text.slice(at, from));
      const run = document.createElement("span");
      run.dir = "ltr"; run.textContent = text.slice(from, to); parts.push(run); at = to;
    }
    if (at < text.length) parts.push(text.slice(at));
    div.replaceChildren(...(text ? parts : [document.createElement("br")]));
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
    this.el.children[line].scrollIntoView({ block: "nearest" });
  }
  slice(a, b) {
    if (a.line === b.line) return this.lines[a.line].slice(a.col, b.col);
    return [this.lines[a.line].slice(a.col), ...this.lines.slice(a.line + 1, b.line), this.lines[b.line].slice(0, b.col)].join("\n");
  }
  after(a, text) {
    const parts = text.split("\n");
    return { line: a.line + parts.length - 1, col: (parts.length === 1 ? a.col : 0) + parts.at(-1).length };
  }
  // Puts text in the place of what is between a and b.
  change(a, b, text) {
    const fresh = (this.lines[a.line].slice(0, a.col) + text + this.lines[b.line].slice(b.col)).split("\n");
    const old = [...this.el.children].slice(a.line, b.line + 1), divs = fresh.map((_, n) => old[n] || document.createElement("div"));
    old.slice(fresh.length).forEach(d => d.remove());
    if (fresh.length > old.length) old.at(-1).after(...divs.slice(old.length));
    this.lines.splice(a.line, b.line - a.line + 1, ...fresh);
    let n = a.line;
    for (; n < a.line + fresh.length; n++) this.draw(n);
    for (; n < this.lines.length && !this.lines[n].trim(); n++) this.draw(n);
    this.mark();
  }
  // A change by the person: can be undone.
  replace(text, range = this.selection()) {
    if (!range) return;
    text = text.replace(/\r\n?/g, "\n");
    const { a, b } = range, removed = this.slice(a, b);
    if (!text && !removed) return;
    this.change(a, b, text);
    this.remember(a, removed, text);
    this.caret(this.after(a, text));
    this.changed();
  }
  remember(a, removed, text) {
    const last = this.done.at(-1), now = performance.now(), end = last && this.after(last.a, last.text);
    this.undone = [];
    // Letters of one word are undone together.
    if (last && now - last.at < 1500 && !removed && !last.removed && /^\S$/.test(text) && end.line === a.line && end.col === a.col) { last.text += text; last.at = now; return; }
    this.done.push({ a, removed, text, at: now });
    if (this.done.length > 500) this.done.shift();
  }
  undo(back = true) {
    const step = (back ? this.done : this.undone).pop();
    if (!step) return;
    const [out, into] = back ? [step.text, step.removed] : [step.removed, step.text];
    this.change(step.a, this.after(step.a, out), into);
    (back ? this.undone : this.done).push({ ...step, at: 0 });
    this.caret(this.after(step.a, into));
    this.changed();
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
    this.replace(fresh.join("\n"), { a: { line: a.line, col: 0 }, b: { line: last, col: old.at(-1).length } });
    const moved = p => p.line > last ? p : { line: p.line, col: p.col && Math.max(0, p.col + fresh[p.line - a.line].length - old[p.line - a.line].length) };
    getSelection().setBaseAndExtent(...this.point(moved(a)), ...this.point(moved(b)));
  }
  key(e) {
    if (e.key === "Tab" && !e.ctrlKey && !e.metaKey && !e.altKey && !e.isComposing) { e.preventDefault(); return this.tab(e.shiftKey); }
    if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
    if (e.code === "KeyZ" || e.code === "KeyY" && !e.metaKey) { e.preventDefault(); this.undo(e.code === "KeyZ" && !e.shiftKey); }
  }
  input(e) {
    const type = e.inputType;
    // Phone keyboards and input methods change the page themselves: sync() reads the result.
    if (this.composing || e.isComposing || !e.cancelable || /Composition/.test(type)) return;
    e.preventDefault();
    if (type === "historyUndo" || type === "historyRedo") return this.undo(type === "historyUndo");
    const t = e.getTargetRanges?.()[0], a = t && this.place(t.startContainer, t.startOffset), b = t && this.place(t.endContainer, t.endOffset);
    const range = a && b ? { a, b } : this.selection();
    if (type.startsWith("delete")) return this.replace("", range);
    if (type === "insertParagraph" || type === "insertLineBreak") return this.replace("\n", range);
    if (type.startsWith("insert")) this.replace(e.data ?? e.dataTransfer?.getData("text/plain") ?? "", range);
  }
  // Takes over what the browser itself changed on the page.
  sync(draw) {
    const seen = [...this.el.childNodes].flatMap(n => n.textContent.split("\n")), now = (seen.length ? seen : [""]).join("\n"), was = this.text;
    if (now !== was) {
      let start = 0, end = 0;
      while (start < was.length && was[start] === now[start]) start++;
      while (end < was.length - start && end < now.length - start && was.at(-1 - end) === now.at(-1 - end)) end++;
      const before = was.slice(0, start).split("\n");
      this.remember({ line: before.length - 1, col: before.at(-1).length }, was.slice(start, was.length - end), now.slice(start, now.length - end));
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
if (typeof module !== "undefined") module.exports = { NoteEditor, Notes };
