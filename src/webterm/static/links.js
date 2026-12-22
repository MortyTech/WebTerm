"use strict";
// Find the web addresses on screen. `lines` holds one character per column.
// Long addresses are cut at the right edge by tmux or Claude Code, so a match that
// reaches the edge continues with the first word of the next row.
const LINK = /https?:\/\/[^\s<>"'`\u2500-\u259f\u0600-\u06ff]+/g;
const LINK_REST = /^( {0,6})([^\s<>"'`\u2500-\u259f\u0600-\u06ff]+)/;
const PAIRS = { ")": "(", "]": "[", "}": "{" };
const count = (s, c) => s.split(c).length - 1;

function trimLink(url) {
  for (;;) {
    const last = url.at(-1);
    if (/[.,;:!?]/.test(last) || (PAIRS[last] && count(url, last) > count(url, PAIRS[last]))) url = url.slice(0, -1);
    else return url;
  }
}

// -> [{ url, parts: [{ row, from, to }] }]
function findLinks(lines) {
  const out = [];
  for (let y = 0; y < lines.length; y++) {
    for (const m of lines[y].matchAll(LINK)) {
      const parts = [{ row: y, from: m.index, to: m.index + m[0].length }];
      let url = m[0], last = y;
      while (parts.at(-1).to >= lines[last].length - 3 && last + 1 < lines.length) {
        const next = lines[last + 1].match(LINK_REST);
        if (!next || /^https?:/.test(next[2])) break;
        last++;
        url += next[2];
        parts.push({ row: last, from: next[1].length, to: next[0].length });
      }
      const clean = trimLink(url);
      for (let extra = url.length - clean.length; extra > 0;) {
        const p = parts.at(-1), n = Math.min(extra, p.to - p.from);
        p.to -= n; extra -= n;
        if (p.to === p.from) parts.pop();
      }
      if (clean.length > 8) out.push({ url: clean, parts });
    }
  }
  return out;
}
const linkOn = (links, row, col) =>
  links.find(l => l.parts.some(p => p.row === row && col >= p.from && col < p.to))?.url || null;
if (typeof module !== "undefined") module.exports = { findLinks, linkOn };
