/* The button that corrects the message box of Claude Code. The text comes from Claude Code itself: it copies
   what is selected, so lines that are only wrapped on the screen stay whole. Pressed again, it puts the old text back. */
let correcting = false;
const bare = s => s.replace(/[\s\u200b-\u200f]/g, "");
const pause = ms => new Promise(done => setTimeout(done, ms));
function wordsChanged(a, b) {
  const old = a.split(/\s+/), now = new Set(b.split(/\s+/));
  return Math.max(1, old.filter(w => !now.has(w)).length);
}
/* The whole text of the box, selected. An error tells why it can not be had. */
async function takeBox(tab) {
  const f = tab.field();
  if (!f) throw new Error("This corrects the message box of Claude Code");
  if (!tab.draft()) throw new Error("The message box is empty");
  if (tab.texts[f.top][f.left] !== "❯") throw new Error("This is a command, not a message");
  if ([f.top - 1, f.end + 1].some(y => /[↑↓]/.test(tab.texts[y]))) throw new Error("The message is too long to correct here");
  // These stand for something that would be lost when the text is written again.
  if (/\[(Image|Pasted text|\.\.\.Truncated)/.test(tab.draft())) throw new Error("A message with a picture or a long pasted text can not be corrected");
  const seen = bare(tab.draft()), text = (await tab.selectField()).replace(/\r/g, "").trimEnd();
  if (!text || bare(text) !== seen) { tab.unselectField(); throw new Error("The text could not be read. Try again."); }
  return text;
}
async function writeBox(tab, text) {
  // A long paste would become "[Pasted text]": so it goes in small pieces, and new lines as Shift+Enter.
  const pieces = text.split("\n").flatMap((line, n) => [...(n ? ["\x1b\r"] : []), ...(line.match(/[^]{1,300}/gu) || []).map(p => `\x1b[200~${p}\x1b[201~`)]);
  if (!tab.fieldText()) throw new Error("The message could not be replaced");       // it would be written twice
  for (const p of pieces) { tab.typed(p); await pause(40); }
}
async function correctBox() {
  const tab = active;
  if (!tab || correcting) return;
  correcting = true; $("correct").classList.add("writing");
  try {
    let old = await takeBox(tab);
    if (tab.corrected?.now === old) {
      await writeBox(tab, tab.corrected.old); tab.corrected = null;
      return toast("Your own text is back");
    }
    tab.unselectField();        // you can go on reading, and typing does not replace it
    const r = await fetch("/api/correct", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text: old }) });
    const data = await r.json().catch(() => ({}));
    if (r.status === 401) return showLogin();
    if (data.key) { voiceOn = false; return askKey(data.error); }
    if (!r.ok) throw new Error(data.error || "The text could not be corrected");
    if (data.text === old) return toast("Nothing to correct");
    if (!tab.field() || bare(tab.draft()) !== bare(old) || await takeBox(tab) !== old) { tab.unselectField(); throw new Error("The message changed meanwhile, so it stays as it is"); }
    await writeBox(tab, data.text);
    tab.corrected = { old, now: data.text };
    const n = wordsChanged(old, data.text);
    toast(`${n} ${n === 1 ? "word" : "words"} corrected. Press again to undo`);
  } catch (err) { toast(err.message); }
  finally { correcting = false; $("correct").classList.remove("writing"); if (!$("voice-key").open) active?.term.focus(); }
}
