// node --test tests/
const test = require("node:test"), assert = require("node:assert");
const S = "../src/webterm/static/";
const { splitRow, isRtl } = require(S + "bidi.js"), { findLinks } = require(S + "links.js");
const { THEMES, contrast, readable, pageColors } = require(S + "themes.js");
const cells = s => [...s].map(c => ({ c, w: 1 }));
const rtl = s => splitRow(cells(s)).filter(p => p.rtl).map(p => [...s].slice(p.from, p.to).join("").trim());

test("directions", () => {
  assert.deepEqual(rtl("plain English"), []);
  assert.deepEqual(rtl("tmux باز کردم"), ["tmux باز کردم"]);
  assert.deepEqual(rtl("❯ سلام"), ["سلام"]);
  assert.deepEqual(rtl("$ echo سلام دنیا"), ["سلام دنیا"]);
  assert.deepEqual(rtl("│ نام   │ status │ توضیح │"), ["نام", "توضیح"]);
  assert.equal(isRtl("a b c d e سلام"), false);
});
test("every column belongs to exactly one piece", () => {
  for (const s of ["", "سلام", "a سلام b", "│ نام │ x   سلام دنیا   y", "root@host:~# ls پوشه"]) {
    let at = 0;
    for (const p of splitRow(cells(s))) { assert.equal(p.from, at); at = p.to; }
    assert.equal(at, [...s].length);
  }
});
test("links", () => {
  const pad = s => s.padEnd(40);
  const long = "https://example.com/" + "a".repeat(35);
  assert.deepEqual(findLinks([pad("see (https://a.example/x_(1)).")]).map(l => l.url), ["https://a.example/x_(1)"]);
  assert.deepEqual(findLinks([long.slice(0, 40), pad(long.slice(40)), pad("next")]).map(l => l.url), [long]);
});
test("themes are readable", () => {
  for (const t of THEMES) {
    assert.equal(t.ansi.length, 16);
    for (const c of t.ansi) assert.ok(contrast(readable(c, t.bg, t.min), t.bg) >= t.min - 0.01, t.id);
    const p = pageColors(t);
    assert.ok(contrast(p["--fg"], p["--panel"]) >= 4, t.id);
  }
});
