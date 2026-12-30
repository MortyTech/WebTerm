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

// "mTLS ══ ztunnel" in a Persian sentence: the line stands between two parts, so the next one is on its left,
// also when both are English. The places that need an invisible right-to-left mark for that.
function lineMarks(texts) {
  const out = new Set(), level = n => /^[─━═┄┅┈┉╌╍]$/.test(texts[n]);
  for (let i = 0, end; i < texts.length; i = end + 1) {
    end = i;
    while (level(end)) end++;
    if (end > i && texts[i - 1] === " " && texts[end] === " ") out.add(i);
  }
  return out;
}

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

// "|" is a border in a table, but only a sign in a sentence with a command such as curl | sh.
// It is a border when the row looks like "| a | b |", or when a row next to it has "|" or "+" in the same column.
// lines: the text of every row -> for every row, whether its "|" are borders.
function barRows(lines) {
  const rows = lines.map(l => [...l.replace(/[\p{M}\u200b-\u200f]/gu, "")]);     // these take no column
  return rows.map((row, y) => row.includes("|") && (/^\s*\|.*\|/.test(lines[y]) ||
    row.some((c, x) => c === "|" && [rows[y - 1], rows[y + 1]].some(r => r?.[x] === "|" || r?.[x] === "+"))));
}
const isRule = (c, bars) => RULE.test(c) && (bars || c !== "|");
// "══ mTLS ══" or "──▶" between words is a sign of the sentence, not a border: a short level line
// with text close to it on both sides. After a line that is a border, as in "── title ──", it is one too. texts: the letters of a row -> for each one, whether it is a border.
function borders(texts, bars) {
  const out = texts.map(c => isRule(c, bars));
  for (let i = 0, words = false, blanks = 0, title = false; i < texts.length; i++) {
    if (!out[i]) { blanks = texts[i] === " " ? blanks + 1 : 0; words = blanks < 3 && (words || !blanks); continue; }
    let end = i;
    while (out[end]) end++;
    let next = end;
    while (texts[next] === " ") next++;
    const level = texts.slice(i, end).every(c => /[─━═┄┅┈┉╌╍]/.test(c));
    if (level && words && !title && end - i <= 8 && next < texts.length && next - end < 3 && !out[next]) out.fill(false, i, end);
    else { words = false; title = level; }
    blanks = 0; i = end - 1;
  }
  return out;
}

// Text in columns with only blanks between them, like "رفت:    کاربر → Loxi   (IP مقصد)". When each such line
// of a block begins in Persian, the whole block is read from the right: its first column belongs there.
// lines: the text of every row -> for every row, whether its columns go from right to left.
function mirrored(lines, bars = barRows(lines)) {
  const out = lines.map(() => false);
  for (let y = 0; y < lines.length; y++) {
    const from = y, rows = [];
    let all = true;
    for (; y < lines.length && lines[y].trim() && !borders([...lines[y]], bars[y]).includes(true); y++) {
      const [first, ...more] = lines[y].trim().split(/ {3,}/);
      if (!more.length) continue;
      rows.push(y);
      all &&= RTL.test(first.match(/\p{L}/u)?.[0]) && isRtl(first) && !MARKER.test(first + " ");
    }
    if (all) for (const n of rows) out[n] = true;
  }
  return out;
}

// → means "then". Between Persian words the next one is on the left, so there it must point to the left.
// Between two English words, which stay from left to right, it is right as it is.
function turnedArrows(texts) {
  const latin = c => /\p{L}/u.test(c) && !RTL.test(c), digit = c => /[0-9\u06f0-\u06f9]/.test(c), out = new Set();
  texts.forEach((c, i) => {
    if (!/^[→⇒⟶⟹➔➜➡⇨]/.test(c)) return;
    let a = i - 1, b = i + 1;
    while (a >= 0 && (digit(texts[a]) || !/\p{L}/u.test(texts[a]))) a--;
    while (b < texts.length && !digit(texts[b]) && !/\p{L}/u.test(texts[b])) b++;
    if (!(a >= 0 && latin(texts[a]) && b < texts.length && (digit(texts[b]) || latin(texts[b])))) out.add(i);
  });
  return out;
}

// cells: [{c: text, w: width, k: style key}] -> [{from, to, rtl}] (cell indexes)
// mirror: the columns go from right to left. Then every piece has a shift: how many columns it moves to the right.
// blink: the row began with a dot a moment ago, which is only off for now. Its text must not move.
// bars: "|" is a border in this row.
// pill: the first cell of a button that lies over the text, and the one after it.
function splitRow(cells, blink = false, mirror = false, bars = false, pill = null) {
  if (pill) return pillRow(cells, blink, bars, ...pill);
  if (mirror) return mirrorRow(cells, blink);
  const out = [];
  const push = (from, to, rtl) => { if (to > from) rtl ? out.push({ from, to, rtl, line: true }) : out.push(...leftToRight(cells, from, to)); };
  if (!cells.some(x => RTL.test(x.c))) return [{ from: 0, to: cells.length, rtl: false }];
  const rule = borders(cells.map(x => x.c), bars);
  let i = 0;
  while (i < cells.length) {
    let start = i;
    while (!(blink && i === 0) && i < cells.length && (cells[i].c === " " || rule[i])) i++;
    push(start, i, false);
    if (i >= cells.length) break;
    // A piece ends at a border, or where a gap of 3+ blanks is followed by text.
    start = i;
    let blanks = 0;
    for (; i < cells.length; i++) {
      if (rule[i]) break;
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
function mirrorRow(cells, blink) {
  const starts = [], blank = i => cells[i].c === " ";
  for (let i = 0, blanks = 3; i < cells.length; i++) {
    if (blank(i)) { blanks++; continue; }
    if (blanks >= 3 || !starts.length) starts.push(i);
    blanks = 0;
  }
  if (blink) starts[0] = 0;
  const width = (a, b) => cells.slice(a, b).reduce((n, x) => n + x.w, 0);
  const out = starts[0] ? [{ from: 0, to: starts[0], rtl: false }] : [];
  starts.forEach((from, n) => {
    const to = starts[n + 1] ?? cells.length;
    out.push({ from, to, rtl: true, line: true, shift: width(to, cells.length) - width(starts[0], from) });
  });
  return out;
}
// Like "↓ Jump to bottom" of Claude Code, in the middle of a line. The button stays where it is. A sentence under
// it goes on from right to left: what comes before the button is on its right, the rest on its left.
function pillRow(cells, blink, bars, from, to) {
  const width = (a, b) => cells.slice(a, b).reduce((n, x) => n + x.w, 0), move = (n, list) => list.map(p => ({ ...p, from: p.from + n, to: p.to + n }));
  const parts = [[0, from], [to, cells.length]].map(([a, b]) => move(a, splitRow(cells.slice(a, b), blink && !a, false, bars)));
  const rest = [...cells.slice(0, from), ...cells.slice(to)].map(x => x.c), text = rest.join("").trim();
  const sentence = isRtl(text) && !MARKER.test(text) && !borders(rest, bars).includes(true) && !/\S {3,}\S/.test(text);
  const place = (a, b, room, right) => {        // right: the column where it ends
    let end = b;
    while (a < b && cells[a].c === " " && !(blink && !a)) a++;
    while (end > a && cells[end - 1].c === " ") end--;
    if (width(a, end) > room) return null;
    if (a === end) return [];
    while (end < b && width(a, end + 1) <= room) end++;
    return [{ from: a, to: end, rtl: true, line: true, shift: right - width(0, end) }];
  };
  const total = width(0, cells.length), one = sentence && place(0, from, width(to, cells.length), total), two = one && place(to, cells.length, width(0, from), width(0, from));
  const found = two ? [...one, { from, to, rtl: false }, ...two] : [...parts[0], { from, to, rtl: false }, ...parts[1]];
  const out = [];
  let at = 0;
  for (const p of found) { if (p.from > at) out.push({ from: at, to: p.from, rtl: false }); out.push(p); at = p.to; }
  if (at < cells.length) out.push({ from: at, to: cells.length, rtl: false });
  return out;
}
if (typeof module !== "undefined") module.exports = { isRtl, splitRow, leftToRight, ltrMarks, lineMarks, ltrRuns, mirrored, turnedArrows, barRows };
