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
// The letters of words with English letters or digits and nothing Persian, such as main.py and (v2).
function latinWords(texts) {
  const out = new Set();
  for (let i = 0, end; i < texts.length; i = end + 1) {
    end = i;
    while (end < texts.length && texts[end] !== " ") end++;
    const word = texts.slice(i, end).join("");
    if (/[A-Za-z0-9]/.test(word) && !RTL.test(word)) for (let n = i; n < end; n++) out.add(n);
  }
  return out;
}
// The places that need an invisible left-to-right mark for that.
const ltrMarks = texts => new Set(ltrRuns(texts).flatMap(r => [...(r.start ? [r.from] : []), ...(r.end ? [r.to] : [])]));

// Lines between two parts of a text, such as ══, ──► and ◄──, as [from, to].
function levelLines(texts) {
  const out = [], level = n => /^[─━═┄┅┈┉╌╍]$/.test(texts[n]);
  for (let i = 0, end; i < texts.length; i = end + 1) {
    end = i;
    while (level(end)) end++;
    if (end === i) continue;
    const from = /^[◄◀◂←]/.test(texts[i - 1]) ? i - 1 : i, to = /^[►▶▸→]/.test(texts[end]) ? end + 1 : end;
    if (texts[from - 1] === " " && texts[to] === " ") out.push([from, to]);
  }
  return out;
}
// "mTLS ══ ztunnel" in a Persian sentence: the line stands between two parts, so the next one is on its left,
// also when both are English. The places that need an invisible right-to-left mark for that.
const lineMarks = texts => new Set(levelLines(texts).map(([from]) => from));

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

// A drawing with branches, such as "کاربر ──► nginx ──► سرور" with "└──► Redis" under it. Its rows belong
// together by their columns, so nothing in it may move. lines: the text of every row -> for every row,
// whether it is in a drawing. panes: the lines are a screen, which can have borders of panes.
const BRANCH = /[└├╰┌╭┬┴┼┗┣┏╚╠╔][─━═┄┅┈┉╌╍]*[►▶▸→>]|[◄◀◂←<][─━═┄┅┈┉╌╍]*[┘┤╯┐╮┬┴┼┛┫┓╝╣╗]|^(?=.*[▼▲↓↑])[\s│┃║|▼▲↓↑]+$/;
function drawings(lines, panes = true) {
  const out = lines.map(() => false), columns = new Map();
  // A line from top to bottom is the border of two panes: their texts have nothing to do with each other.
  for (const l of lines) for (const m of l.matchAll(/[│├┤┼]/g)) columns.set(m.index, (columns.get(m.index) || 0) + 1);
  if (panes && lines.length > 3 && [...columns.values()].some(n => n >= lines.length - 1)) return out;
  for (let y = 0; y < lines.length; y++) {
    const from = y;
    while (y < lines.length && lines[y].trim()) y++;
    if (lines.slice(from, y).some(l => BRANCH.test(l))) out.fill(true, from, y);
  }
  return out;
}
// Each text between lines, arrows and gaps has its own direction, and stays in its columns.
function drawingRow(cells) {
  const out = [], sign = i => /^[\u2500-\u259f|►▶▸◄◀◂→←▼▲↓↑]/.test(cells[i].c), blank = i => cells[i].c === " ";
  for (let i = 0, at = 0; i < cells.length;) {
    if (sign(i) || blank(i)) { i++; if (i === cells.length) out.push({ from: at, to: i, rtl: false }); continue; }
    const from = i;
    while (i < cells.length && !sign(i) && !(blank(i) && (i + 1 === cells.length || blank(i + 1) || sign(i + 1)))) i++;
    if (from > at) out.push({ from: at, to: from, rtl: false });
    if (isRtl(cells.slice(from, i).map(x => x.c).join(""))) out.push({ from, to: i, rtl: true, line: true });
    else out.push(...leftToRight(cells, from, i));
    at = i;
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
  // The next part after ──► is always on its left (see lineMarks).
  for (const [from, to] of levelLines(texts)) for (const i of [from, to - 1]) if (!/^[─━═┄┅┈┉╌╍]$/.test(texts[i])) out.add(i);
  return out;
}

// cells: [{c: text, w: width, k: style key}] -> [{from, to, rtl}] (cell indexes)
// mirror: the columns go from right to left. Then every piece has a shift: how many columns it moves to the right.
// blink: the row began with a dot a moment ago, which is only off for now. Its text must not move.
// bars: "|" is a border in this row.
// pill: the first cell of a button that lies over the text, and the one after it.
// drawing: the row is a part of a drawing.
function splitRow(cells, blink = false, mirror = false, bars = false, pill = null, drawing = false) {
  if (pill) return pillRow(cells, blink, bars, ...pill);
  if (drawing) return drawingRow(cells);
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
// The notes: which lines must keep their columns. "table": its cells are between borders. "drawing": also a line between
// two ```. Every other line, "", is a sentence.
function lineKinds(lines) {
  const out = lines.map(() => ""), drawn = drawings(lines, false), fence = l => /^\s*```/.test(l);
  const signs = l => [...l.replace(/[\p{M}\u200b-\u200f]/gu, "")].flatMap((c, x) => c === "|" || c === "+" ? [x] : []).join();
  const pipes = lines.map(l => l.includes("|") || /^\s*\+[-=+]+\+\s*$/.test(l) ? signs(l) : /^[-+\s]+$/.test(l) ? signs(l) : "");
  lines.forEach((l, y) => {
    // "|" in the same columns as in a line next to it: two of them, or one over a line like ----+----.
    const same = [y - 1, y + 1].some(n => pipes[y] && pipes[y] === pipes[n] && (pipes[y].includes(",") || /^[-+|\s]+$/.test(lines[n]) || /^[-+|\s]+$/.test(l)));
    const next = [y - 1, y + 1].some(n => pipes[y] && pipes[y] === pipes[n] && [n - 1, n + 1].some(m => m !== y && pipes[m] === pipes[y]));
    if (/[│┃║┌┐└┘├┤┬┴┼╭╮╰╯╔╗╚╝╠╣╦╩╬┏┓┗┛┣┫┳┻╋]/.test(l)) out[y] = "table";
    else if (same || next) out[y] = "table";
    if (drawn[y]) out[y] = "drawing";
  });
  for (let y = 0, open = -1; y < lines.length; y++) {
    if (!fence(lines[y])) continue;
    if (open < 0) { open = y; continue; }
    for (let n = open + 1; n < y; n++) out[n] = lines[n].trim() ? out[n] || "drawing" : "";
    open = -1;
  }
  return out;
}
// The letters of a text in columns, like on a terminal, each with its place in the text.
function textCells(text) {
  const out = [];
  let at = 0, x = 0;
  for (const c of text) {
    if (out.length && /[\p{M}\u200b-\u200f\ufe0f]/u.test(c)) out.at(-1).c += c;
    else {
      const w = c === "\t" ? 4 - x % 4 : /[\p{Emoji_Presentation}\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\uff00-\uff60]/u.test(c) ? 2 : 1;
      out.push({ c: c === "\t" ? " " : c, w, at }); x += w;
    }
    at += c.length;
  }
  return out;
}
if (typeof module !== "undefined") module.exports = { isRtl, splitRow, leftToRight, ltrMarks, lineMarks, ltrRuns, mirrored, turnedArrows, barRows, drawings, latinWords, lineKinds, textCells };
