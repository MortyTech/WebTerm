// The page only gets the visible screen: tmux or the program itself does the scrolling. To keep a
// selection on its text, compare every new screen with the lines seen before, find how far
// the text moved, and remember the lines that left the screen.
const rowKey = t => t.trimEnd();
// tmux writes its position, like [12/340], over the end of the first row while scrolling.
const cutAt = (t, y) => { const m = y === 0 && /\[\d+\/\d+\]$/.exec(t); return m ? m.index : Infinity; };

class Track {
  // texts: the rows of the screen. read(y, cut): what to remember of a row.
  constructor(texts, read) {
    Object.assign(this, { offset: 0, top: 0, bottom: texts.length - 1, known: false, lost: false, last: texts, read });
    this.lines = new Map(); this.index = new Map();     // line number → row, text → line numbers
    this.keep = () => false;                            // lines that must not be replaced
    this.covers = () => false;                          // lines of the selection
    texts.forEach((_, y) => this.put(y));
  }
  forget(v) {
    const line = this.lines.get(v);
    if (line) { this.lines.delete(v); this.index.get(line.key).delete(v); }
  }
  put(y) {
    const v = y + this.offset, cut = cutAt(this.last[y], y), text = this.last[y].slice(0, cut), key = rowKey(text);
    this.forget(v);
    this.lines.set(v, { text, key, cut, data: this.read(y, cut) });
    if (!this.index.has(key)) this.index.set(key, new Set());
    this.index.get(key).add(v);
  }
  same(y, line) {
    if (!line) return false;
    const n = Math.min(cutAt(this.last[y], y), line.cut);
    return rowKey(this.last[y].slice(0, n)) === rowKey(line.text.slice(0, n));
  }
  update(texts) {
    const old = this.last, count = texts.length, votes = new Map();
    this.last = texts;
    // A selection can stay for hours: do not collect everything that is printed meanwhile.
    if (this.done && this.lines.size > 4000) {
      for (const v of [...this.lines.keys()]) if (!this.keep(v) && Math.abs(v - this.offset) > 1000) this.forget(v);
    }
    if (count !== old.length) this.bottom = Math.min(count - 1, this.bottom + (this.known ? count - old.length : count));
    const changed = y => this.lost || texts[y] !== old[y];
    let all = 0, moved = 0, filled = 0;
    for (let y = 0; y < count; y++) {
      const key = rowKey(texts[y]);
      if (key && y >= this.top && y <= this.bottom) filled++;
      if (!key || !changed(y)) continue;
      if (y >= this.top && y <= this.bottom) moved++;
      const at = this.index.get(key);
      if (!at?.size) { all += .5; continue; }
      all += 1 / at.size;
      for (const v of at) {
        const from = v - this.offset;
        // Text that is still in its old place did not move here.
        if (!this.lost && (from === y || from >= 0 && from < count && texts[from] === old[from])) continue;
        votes.set(v - y, (votes.get(v - y) || 0) + (this.covers(v) ? 4 : 1) / at.size);
      }
    }
    const [offset, votesFor] = [...votes].reduce((a, b) => b[1] > a[1] ? b : a, [0, 0]);
    // Other parts of the screen can move too, such as a status line under a growing input box.
    // What counts is the selected text: is it still in its place, or where the votes say?
    let stayed = 0, went = 0;
    if (!this.lost) for (let y = 0; y < count; y++) {
      const here = y + this.offset, there = y + offset;
      if (!rowKey(texts[y])) continue;
      if (this.covers(here) && this.same(y, this.lines.get(here))) stayed++;
      if (this.covers(there) && this.same(y, this.lines.get(there))) went++;
    }
    const stays = stayed > went || stayed && stayed === went && filled - moved > votesFor;
    if (!stays && votesFor >= (this.lost ? 1.9 : .9) && votesFor >= .3 * all) return this.shift(offset, old);
    if (this.lost) return;
    if (!stayed && moved >= 3 && moved > .6 * filled) { this.lost = true; return; }     // another screen
    for (let y = this.top; y <= this.bottom; y++) {
      const line = this.lines.get(y + this.offset), same = this.same(y, line);
      if (line && this.keep(y + this.offset)) line.gone = !same;
      else if (!same || cutAt(texts[y], y) > line.cut) this.put(y);
    }
  }
  shift(offset, old) {
    const now = this.last, count = now.length, by = offset - this.offset, before = this.offset;
    const line = y => this.lines.get(y + offset);
    if (!this.lost) {
      // Only a part of the screen scrolls: find it, so that a status line or an input box stays out.
      let first = count, last = -1;
      for (let y = 0; y < count; y++) {
        if (rowKey(now[y]) && now[y] !== old[y] && this.same(y, line(y))) { first = Math.min(first, y); last = y; }
      }
      const [sureFirst, sureLast] = [first, last];
      while (first > 0 && this.same(first - 1, line(first - 1))) first--;
      while (last < count - 1 && this.same(last + 1, line(last + 1))) last++;
      // New rows came in on one side. A row that did not move there belongs to the fixed part.
      const still = y => rowKey(now[y]) && now[y] === old[y];
      // Going back to lines seen before says nothing new about the scrolling part.
      const back = this.known && this.lines.has(by > 0 ? this.bottom + before + 1 : this.top + before - 1);
      let top = first, bottom = last;
      if (back) [top, bottom] = [this.top, this.bottom];
      else if (by > 0) {
        bottom = Math.min(count - 1, last + by);
        for (let y = sureLast + by + 1; y <= bottom; y++) if (still(y)) bottom = y - 1;
      } else {
        top = Math.max(0, first + by);
        for (let y = sureFirst + by - 1; y >= top; y--) if (still(y)) top = y + 1;
      }
      if (this.known) { top = Math.min(top, this.top); bottom = Math.max(bottom, this.bottom); }
      else for (let y = 0; y < count; y++) if (y < top || y > bottom) this.forget(y + before);
      Object.assign(this, { top, bottom, known: true });
    }
    this.offset = offset; this.lost = false;
    for (let y = this.top; y <= this.bottom; y++) {
      const l = line(y);
      if (!l || cutAt(now[y], y) > l.cut) this.put(y);
    }
  }
}
if (typeof module !== "undefined") module.exports = { Track };
