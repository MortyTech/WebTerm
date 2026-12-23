"use strict";
// Pure logic: split one terminal row into fixed-width pieces and pick a
// direction for each. A piece never moves out of its own columns, so tables,
// boxes and side-by-side panes keep their shape.
const RTL = /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufeff]/;
const RULE = /^[\u2500-\u259f|]$/;
const SHELL = /^(?:[^\s@]+@[^\s]+[#$] |[$#]\s+)/;
// These stay on the left. The dot of an answer (●) belongs to its text and goes to the right with it.
const MARKER = /^(?:[^\s@]+@[^\s]+[#$] |[❯>›⎿•✻✽✶✢·$#]\s+)/;

function isRtl(text) {
  if (!RTL.test(text)) return false;
  const words = text.match(/[\p{L}\p{M}\p{N}_\u200c./:@-]+/gu) || [];
  let rtl = 0, ltr = 0;
  for (const w of words) RTL.test(w) ? rtl++ : /\p{L}/u.test(w) && ltr++;
  const first = text.match(/\p{L}/u);
  return (first && RTL.test(first[0])) || rtl * 3 >= ltr;
}

// Dashes, slashes and dots have no direction of their own. In a Persian sentence the browser would put
// those at the edge of an English part on the wrong side: --output looks like output--. This finds the
// parts that must stay together: from and to are indexes of texts, start and end tell which edges have signs.
const CLOSE = { ")": "(", "]": "[", "}": "{", ">": "<" };
function ltrRuns(texts) {
  const runs = [];
  for (let i = 0; i < texts.length;) {
    if (RTL.test(texts[i])) { i++; continue; }
    let end = i;
    while (end < texts.length && !RTL.test(texts[end])) end++;
    let first = i, last = end - 1;
    const word = c => /^[A-Za-z0-9_]/.test(c);
    while (first < end && !word(texts[first])) first++;
    while (last > first && !word(texts[last])) last--;
    if (first < end) {
      let a = first, b = last;
      while (a > i && /^[-./~$@#\\+&=]$/.test(texts[a - 1])) a--;
      // A full stop or dots that end the Persian text before are not a part of the word.
      if (a === i && i > 0 || texts[a + 1] === "." && texts[a + 2] !== "/") while (a < first && texts[a] === ".") a++;
      const open = [];
      for (let n = a; n <= b; n++) if ("([{<".includes(texts[n])) open.push(texts[n]); else if (CLOSE[texts[n]] === open.at(-1)) open.pop();
      for (let n = b + 1; n < end; n++) {
        const c = texts[n];
        if (c === "(" && texts[n + 1] === ")") { b = ++n; continue; }
        if (CLOSE[c] && open.at(-1) === CLOSE[c]) { open.pop(); b = n; continue; }
        if (!/^[-/~\\+*=]$/.test(c)) break;
        b = n;
      }
      if (a < first || b > last) runs.push({ from: a, to: b + 1, start: a < first, end: b > last });
    }
    i = end;
  }
  return runs;
}
// The places that need an invisible left-to-right mark for that.
const ltrMarks = texts => new Set(ltrRuns(texts).flatMap(r => [...(r.start ? [r.from] : []), ...(r.end ? [r.to] : [])]));

// Persian words inside a left-to-right piece: each run is one box, so its
// letters stay joined and the text after it keeps its column.
function leftToRight(cells, from, to) {
  const out = [];
  let i = from, start = from;
  while (i < to) {
    if (!RTL.test(cells[i].c)) { i++; continue; }
    if (i > start) out.push({ from: start, to: i, rtl: false });
    start = i;
    let end = i;
    for (; i < to && (RTL.test(cells[i].c) || cells[i].c === " " && cells[i - 1].c !== " "); i++) if (cells[i].c !== " ") end = i + 1;
    out.push({ from: start, to: end, rtl: true });
    start = i = end;
  }
  if (to > start) out.push({ from: start, to, rtl: false });
  return out;
}

// cells: [{c: text, w: width, k: style key}] -> [{from, to, rtl}] (cell indexes)
// blink: the row began with a dot a moment ago, which is only off for now. Its text must not move.
function splitRow(cells, blink = false) {
  const out = [];
  const push = (from, to, rtl) => { if (to > from) rtl ? out.push({ from, to, rtl, line: true }) : out.push(...leftToRight(cells, from, to)); };
  if (!cells.some(x => RTL.test(x.c))) return [{ from: 0, to: cells.length, rtl: false }];
  let i = 0;
  while (i < cells.length) {
    let start = i;
    while (!(blink && i === 0) && i < cells.length && (cells[i].c === " " || RULE.test(cells[i].c))) i++;
    push(start, i, false);
    if (i >= cells.length) break;
    // A piece ends at a border, or where a gap of 3+ blanks is followed by text.
    start = i;
    let blanks = 0;
    for (; i < cells.length; i++) {
      if (RULE.test(cells[i].c)) break;
      if (cells[i].c === " ") { blanks++; continue; }
      if (blanks >= 3) break;
      blanks = 0;
    }
    let end = i;
    const more = i < cells.length;
    if (more && blanks) end--;           // keep one blank before the next piece
    const text = cells.slice(start, end).map(x => x.c).join("");
    const shell = text.match(SHELL);     // commands read left to right
    if (!isRtl(text) || (shell && !RTL.test(text[shell[0].length] || ""))) { push(start, i, false); continue; }
    const m = text.match(MARKER);
    let body = start;
    if (m) for (let n = 0; n < m[0].length && body < end; body++) n += cells[body].c.length;
    push(start, body, false);
    push(body, end, true);
    push(end, i, false);
  }
  return out;
}
if (typeof module !== "undefined") module.exports = { isRtl, splitRow, leftToRight, ltrMarks, ltrRuns };
