// node --test tests/
const test = require("node:test"), assert = require("node:assert");
const S = "../src/webterm/static/";
const { splitRow, isRtl, ltrMarks, lineMarks, mirrored, turnedArrows, barRows, drawings, latinWords, lineKinds, textCells } = require(S + "bidi.js"), { findLinks } = require(S + "links.js");
const { THEMES, contrast, readable, pageColors } = require(S + "themes.js");
const { readStrikes, writeStrikes } = require(S + "notes.js");
const { Track } = require(S + "track.js");
const cells = s => [...s].map(c => ({ c, w: 1 }));
const rtl = s => splitRow(cells(s)).filter(p => p.rtl).map(p => [...s].slice(p.from, p.to).join("").trim());

test("directions", () => {
  assert.deepEqual(rtl("plain English"), []);
  assert.deepEqual(rtl("tmux باز کردم"), ["tmux باز کردم"]);
  assert.deepEqual(rtl("❯ سلام"), ["سلام"]);
  assert.deepEqual(rtl("● سلام"), ["● سلام"]);
  assert.deepEqual(splitRow(cells("  سلام"), true), [{ from: 0, to: 6, rtl: true, line: true }]);
  assert.deepEqual(rtl("$ echo سلام دنیا"), ["سلام دنیا"]);
  assert.deepEqual(rtl("│ نام   │ status │ توضیح │"), ["نام", "توضیح"]);
  assert.equal(isRtl("a b c d e سلام"), false);
});
test("signs stay with their English word", () => {
  const marked = s => { const m = ltrMarks([...s]); return [...s, ""].map((c, i) => (m.has(i) ? "|" : "") + c).join(""); };
  for (const [text, good] of Object.entries({
    "مثل `--output` که میشه -o یا": "مثل `|--output` که میشه |-o یا",
    "مثل --column NAME یا -c مثل": "مثل |--column NAME یا |-c مثل",
    "با --name <NAME> بزن": "با |--name <NAME>| بزن",
    "دستور /restart و ~/a/ و .env رو": "دستور |/restart و |~/a/| و |.env رو",
    "تابع run() و C++ و ./x.sh": "تابع run()| و C++| و |./x.sh",
    "برنامه tmux. بعد (vim) و - یک": "برنامه tmux. بعد (vim) و - یک",
    "صبر کن...ok و دما -5 شد": "صبر کن...ok و دما |-5 شد",
    "آخرش --long": "آخرش |--long", "مسیر src/": "مسیر src/|",
  })) assert.equal(marked(text), good);
});
test("every column belongs to exactly one piece", () => {
  for (const s of ["", "سلام", "a سلام b", "│ نام │ x   سلام دنیا   y", "root@host:~# ls پوشه"]) {
    let at = 0;
    for (const p of splitRow(cells(s))) { assert.equal(p.from, at); at = p.to; }
    assert.equal(at, [...s].length);
  }
});
test("columns of a Persian block go from right to left", () => {
  const two = ["  رفت:     کاربر → Loxi   (IP مقصد)", "  برگشت:   نود → اینترنت"];
  assert.deepEqual(mirrored(["", ...two, "", "نام   status"]), [false, true, true, false, true]);
  assert.deepEqual(mirrored([...two, "nginx   خاموش"]), [false, false, false]);       // a table that begins in English
  assert.deepEqual(mirrored(["│ نام   وضعیت │", "❯ سلام   دنیا", "یک خط ساده"]), [false, false, false]);
  const s = "  نام   status   سرور   ", p = splitRow(cells(s), false, true), n = [...s].length;
  assert.deepEqual(p.map(q => [...s].slice(q.from, q.to).join("").trim()), ["", "نام", "status", "سرور"]);
  assert.deepEqual(p.slice(1).map(q => n - q.to - q.shift), [0, 6, 15]);              // free columns on the right
});
test("a drawing with branches keeps its columns", () => {
  const draw = ["  سرویس‌ها ──► collector ──► SigNoz    (همه چیز)", "                       └──► Langfuse  (همه چیز)  ◄── مشکل اینجاست"];
  assert.deepEqual(drawings(["متن", "", ...draw, "", "- متن"]), [false, false, true, true, false, false]);
  assert.deepEqual(drawings(["کاربر", "  │", "  ▼", "سرور"]), [true, true, true, true]);
  for (const t of [["کاربر ──► سرور"], ["├── src   پوشه", "└── docs"], ["┌────┬────┐", "│ نام │ a → b │", "└────┴────┘"]]) assert.ok(!drawings(t).includes(true), t[0]);
  assert.ok(!drawings(["متن │ a", "└──► │ b", "متن  │ c", "متن  │ d", "متن  │ e"].map(l => l.replace(/ *│/, "").padEnd(8) + "│ x")).includes(true));   // two panes
  const parts = draw.map(s => splitRow(cells(s), false, false, false, null, true).map(p => ({ ...p, t: [...s].slice(p.from, p.to).join("") })));
  parts.forEach((p, y) => assert.equal(p.map(q => q.t).join(""), draw[y]));
  assert.deepEqual(parts.map(p => p.filter(q => q.rtl).map(q => q.t)), [["سرویس‌ها", "(همه چیز)"], ["(همه چیز)", "مشکل اینجاست"]]);
  assert.ok(parts.flat().every(q => !q.shift));
});
test("a line with an arrow points to the next part in a sentence", () => {
  const s = [..."سرویس ──► nginx ──► API ◄── مشکل"], at = c => s.flatMap((x, i) => x === c ? [i] : []);
  assert.deepEqual([...turnedArrows(s)].sort((a, b) => a - b), [...at("►"), ...at("◄")]);
  assert.equal(lineMarks(s).size, 3);
});
test("tables and drawings in the notes", () => {
  const box = ["┌────┬────┐", "│ نام │ x  │", "└────┴────┘"];
  assert.deepEqual(lineKinds(["متن", "", ...box, "متن"]), ["", "", "table", "table", "table", ""]);
  assert.deepEqual(lineKinds(["کاربر ──► nginx", "       └──► redis", "", "کاربر ──► سرور"]), ["drawing", "drawing", "", ""]);
  assert.deepEqual(lineKinds(["| نام | سن |", "|-----|----|", "| علی | ۲۰ |"]), ["table", "table", "table"]);
  assert.deepEqual(lineKinds([" نام  | سن", "------+----", " رضا  | ۲۰"]), ["table", "table", "table"]);
  assert.deepEqual(lineKinds(["با curl | sh نصب کن", "با cat x | sh ببین", "- یک", "- دو"]), ["", "", "", ""]);
  assert.deepEqual(lineKinds(["```", "نام   سن", "", "x", "```", "متن", "```", "باز"]), ["", "drawing", "", "drawing", "", "", "", ""]);
  const c = textCells("می\u200cشد\tx👍y");
  assert.equal(c.map(x => x.w).join(""), "111141" + "21"); assert.deepEqual(c.slice(4).map(x => x.at), [5, 6, 7, 9]);
});
test("English words in a checked text", () => {
  const s = [..."فایل main.py و (v2) ،nginx ."], got = latinWords(s);
  assert.equal(s.map((c, i) => got.has(i) ? c : "_").join("").replace(/_+/g, " ").trim(), "main.py (v2)");
});
test("a pipe in a sentence is not a border", () => {
  const line = "- نصبش با curl | sh است.";
  assert.deepEqual(rtl(line), [line]);
  assert.deepEqual(barRows(["متن", line, "| sh است.", ""]), [false, false, false, false]);
  assert.deepEqual(barRows(["| نام | سن |"]), [true]);
  assert.deepEqual(barRows([" نام  | سن", "------+----", " می\u200cشد | ۲۰", "(1 row)"]), [true, false, true, false]);
  const row = " علی | ۲۰", p = splitRow(cells(row), false, false, true).filter(q => q.rtl);
  assert.deepEqual(p.map(q => row.slice(q.from, q.to).trim()), ["علی", "۲۰"].filter(t => isRtl(t)));
});
test("a short line between words is a part of the sentence", () => {
  for (const s of ["sidecar:  [پاد A + پروکسی] ══ mTLS ══ [پاد B + پروکسی]", "کاربر ──▶ سرور"]) assert.deepEqual(rtl(s), [s]);
  assert.deepEqual(rtl("── عنوان ── متن"), ["عنوان", "متن"]);
  assert.deepEqual(rtl("├── نام ──┤"), ["نام"]);
  assert.deepEqual(rtl("│ نام ── شهر │ سن │"), ["نام ── شهر", "سن"]);
});
test("the text after a line is on its left", () => {
  assert.deepEqual([...lineMarks([..."سرور ══ mTLS ══ ztunnel"])], [5, 13]);
  assert.deepEqual([...lineMarks([..."A ──▶ B ──"])], [2]);
});
test("a button over the text stays, the sentence goes around it", () => {
  const draw = (s, a, b) => splitRow(cells(s), false, false, false, [a, b]).map(p => [[...s].slice(p.from, p.to).join("").trim(), p.from + (p.shift || 0), p.to + (p.shift || 0), p.rtl]).filter(p => p[0]);
  const pill = " ↓ Jump to it ", gap = " ".repeat(10);
  assert.deepEqual(draw("  سلام دنیا " + gap.slice(2) + pill + gap + gap, 20, 34), [["سلام دنیا", 36, 54, true], [pill.trim(), 20, 34, false]]);
  assert.deepEqual(draw("یک دو سه چهار پنج شش" + pill + "ده یازده" + gap + "  ", 20, 34), [["یک دو سه چهار پنج شش", 34, 54, true], [pill.trim(), 20, 34, false], ["ده یازده", 0, 20, true]]);
  assert.deepEqual(draw("│ نام │ سن           " + pill + "      │", 21, 35).map(p => p[0]), ["│", "نام", "│", "سن", pill.trim(), "│"]);
});
test("struck text in the file of the notes", () => {
  assert.deepEqual(readStrikes("a ~~bc~~ d"), ["a bc d", "001100"]);
  for (const s of ["", "~~نان~~ و ~~شیر~~", "~~~~~~~~", "a ~~ b ~~ c", "x~~y", "~/a ~~b~~"]) assert.equal(writeStrikes(...readStrikes(s)), s);
  assert.equal(writeStrikes("a b  c", "011100"), "a ~~b~~  c");
  assert.equal(writeStrikes("a~~b", "1111"), "a~~b");                        // it would read as another text
  assert.equal(readStrikes(writeStrikes("~/x", "111"))[0], "~/x");
});
test("arrows point to the next word", () => {
  const turned = s => turnedArrows([...s]).size;
  assert.deepEqual(["کاربر → Loxi → نود", "منوی File → Save رو بزن", "۱ → ۲", "نسخه v1 → v2", "a ← ب"].map(turned), [2, 0, 1, 0, 0]);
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

// A screen of 12 rows: a title, 8 rows of a long text, an input box and a status line.
const long = Array.from({ length: 200 }, (_, i) => i % 5 === 3 ? "" : i % 5 === 4 ? "}" : `line ${i}`);
const screen = (at, clock = 1) => ["title", ...long.slice(at, at + 8), "────", "❯", `status ${clock}`].map(s => s.padEnd(20));
const seen = t => { for (let y = t.top; y <= t.bottom; y++) assert.equal(t.lines.get(y + t.offset).text.trimEnd(), long[y + t.offset - 1 + t.start]); };
test("text is followed while it scrolls", () => {
  const t = new Track(screen(100), () => null);
  t.start = 100;
  let at = 100;
  for (const by of [3, 3, 2, 1, 3, -1, -3, -3, -3, -3, -2, -3, 1]) {
    at += by; t.update(screen(at, at));
    assert.equal(t.offset, at - 100); assert.equal(t.lost, false); seen(t);
  }
  for (let i = 90; i < 118; i++) if (t.lines.get(i - 99)) assert.equal(t.lines.get(i - 99).text.trimEnd(), long[i]);
  assert.deepEqual([t.top, t.bottom], [1, 8]);
});
test("a small change or a new line is not scrolling", () => {
  const rows = ["$ ls", "a", "b", "$", "", ""].map(s => s.padEnd(9)), t = new Track(rows, () => null);
  t.update(["$ ls", "a", "b", "$", "$", ""].map(s => s.padEnd(9)));
  assert.equal(t.offset, 0);
  t.update(["$ ls", "a", "b", "$", "$ x", ""].map(s => s.padEnd(9)));
  assert.equal(t.offset, 0); assert.equal(t.lost, false);
});
test("another screen hides the selection until the text is back", () => {
  const t = new Track(screen(100), () => null);
  t.update(screen(102)); t.update(screen(20)); assert.equal(t.lost, true);
  t.update(screen(101)); assert.equal(t.lost, false); assert.equal(t.offset, 1);
});
test("the position tmux shows is not part of the text", () => {
  const t = new Track(["one two three four", "b", "c", "d"].map(s => s.padEnd(20)), () => null);
  t.update(["zero".padEnd(15) + "[1/9]", ...["one two three four", "b", "c"].map(s => s.padEnd(20))]);
  assert.equal(t.offset, -1); assert.equal(t.lines.get(-1).key, "zero");
});
test("a long wait does not collect everything, and the selection stays", () => {
  const at = i => Array.from({ length: 10 }, (_, y) => `line ${i + y}`), t = new Track(at(0), () => null);
  t.done = true; t.keep = v => v < 3;
  for (let i = 5; i < 9000; i += 5) t.update(at(i));
  assert.equal(t.offset, 8995); assert.ok(t.lines.size < 4100); assert.equal(t.lines.get(2).key, "line 2");
});
test("a growing input box does not move the selection", () => {
  const before = ["● answer", "  more", "", "────", "❯", "────", "  auto mode", "", "", ""], after = ["● answer", "  more", "", "────", "❯ > answer", "  > more", "  ok", "────", "  auto mode", ""];
  const t = new Track(before, () => null);
  t.covers = v => v < 2; t.keep = t.covers; t.done = true;
  t.update(after); assert.equal(t.offset, 0); assert.equal(t.lost, false);
  t.update(["● answer", "  more", "", "────", "❯", "────", "  auto mode", "", "", ""]); assert.equal(t.offset, 0);
  t.update(["  more", "", "● next", "  text", "", "────", "❯", "────", "  auto mode", ""]); assert.equal(t.offset, 1);
});
test("a recording becomes a WAV file", () => {
  const { wavOf } = require(S + "voice.js"), b = Buffer.from(wavOf([Int16Array.from([0, 5]), Int16Array.from([-7, 32767])]));
  assert.equal(b.length, 52);
  assert.equal(b.toString("latin1", 0, 4) + b.toString("latin1", 8, 16), "RIFFWAVEfmt ");
  assert.equal(b.readUInt32LE(24), 16000);
  assert.deepEqual([0, 1, 2, 3].map(i => b.readInt16LE(44 + i * 2)), [0, 5, -7, 32767]);
});
test("a recording ends after a pause, not between words", () => {
  const { Ear } = require(S + "voice.js");
  const run = (noise, parts) => {         // [seconds, loudness, are there new words]: when does it end?
    const ear = new Ear(0);
    let now = 0, n = 0;
    for (const [seconds, loud, words] of parts) for (let i = 0; i < seconds * 10; i++) {
      now += 100;
      ear.hear(Int16Array.from({ length: 1600 }, (_, k) => (k % 2 ? 1 : -1) * (noise * (1 + (i % 3) / 5) + (i % 4 ? loud : 0))), now);
      if (words && i % 5 === 0) ear.read("w" + n++, now);
      if (ear.done(now)) return now / 1000;
    }
    return null;
  };
  for (const noise of [0, 60, 500]) {
    const end = run(noise, [[3, 4000, true], [1.5, 0, false], [3, 4000, true], [5, 0, false]]);
    assert.ok(end > 9.3 && end < 9.8, `${noise}: ${end}`);
  }
  assert.equal(run(50, [[2, 4000, true], [1.8, 0, false], [1, 4000, true]]), null);
  assert.equal(run(50, [[9, 0, false], [2, 4000, true]]), null);                 // time to think first
  assert.equal(run(50, [[20, 0, false]]), 10);
  const other = run(50, [[3, 4000, true], [20, 3000, false]]);                   // somebody else, or music
  assert.ok(other > 8 && other < 9.1, other);
});
test("emoji are found by English and Persian words", () => {
  const { findEmoji } = require(S + "emojis.js"), groups = JSON.parse(require("node:fs").readFileSync(__dirname + "/" + S + "vendor/emoji/emoji.json"));
  const first = text => findEmoji(groups, text).slice(0, 8).map(e => e[0]);
  for (const [text, sign] of [["rocket", "🚀"], ["roc", "🚀"], ["موشک", "🚀"], ["قلب", "❤️"], ["red heart", "❤️"], ["Warn", "⚠️"], ["كتاب", "📖"], ["thumbs up", "👍"]])
    assert.ok(findEmoji(groups, text).some(e => e[0] === sign), `${text}: ${first(text)}`);
  assert.equal(first("rocket")[0], "🚀");
  assert.deepEqual(first("qwxz"), []);
  assert.ok(groups.flatMap(g => g[1]).length > 1800);
});
