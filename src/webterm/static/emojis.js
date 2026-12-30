/* The emoji button: a list with a search in English and Persian, and the font that draws the emoji. */
const RECENT_MAX = 24;
let emojiGroups = null, emojiInto = null;

const plainWord = s => s.toLowerCase().replace(/ي/g, "ی").replace(/ك/g, "ک").replace(/[\u064b-\u0652\u0654]/g, "").replace(/\u200c/g, "");
/* Every word must begin a word of the emoji. The ones that match in their name come first. */
function findEmoji(groups, text) {
  const words = plainWord(text).split(/\s+/).filter(Boolean), found = [[], []];
  for (const [, all] of groups) for (const e of all) {
    const name = " " + plainWord(e[1]), more = name + " " + plainWord(e[2]);
    if (words.every(w => name.includes(" " + w))) found[0].push(e);
    else if (words.every(w => more.includes(" " + w))) found[1].push(e);
  }
  return found.flat();
}
if (typeof module === "object") module.exports = { findEmoji };

function drawEmojis() {
  const text = $("emoji-text").value.trim(), known = new Map(emojiGroups.flatMap(g => g[1]).map(e => [e[0], e]));
  const recent = store.get("emoji", []).map(s => known.get(s)).filter(Boolean);
  const groups = text ? [["", findEmoji(emojiGroups, text)]] : [...(recent.length ? [["Recent", recent]] : []), ...emojiGroups];
  $("emoji-list").replaceChildren(...groups.map(([title, all]) => {
    const part = document.createElement("section"), h = document.createElement("h2"), box = document.createElement("div");
    h.textContent = title || (all.length ? "" : "Nothing found");
    part.style.setProperty("--rows", Math.ceil(all.length / 9));
    box.append(...all.map(([sign, name]) => {
      const b = document.createElement("button");
      b.type = "button"; b.textContent = sign; b.title = name; b.setAttribute("aria-label", name);
      return b;
    }));
    if (h.textContent) part.append(h);
    part.append(box);
    return part;
  }));
  $("emoji-list").scrollTop = 0;
}
function putEmoji(sign, stay) {
  store.set("emoji", [sign, ...store.get("emoji", []).filter(s => s !== sign)].slice(0, RECENT_MAX));
  const { range, tab } = emojiInto || {};
  if (range) { notes.editor.replace(sign, range); emojiInto.range = notes.editor.selection(); }
  else if (tab?.open()) tab.term.input(sign);
  else toast("Not connected. Try again.");
  if (!stay) $("emojis").hidePopover();
}
function emojiMenu() {
  const box = $("emojis"), input = $("emoji-text");
  $("emoji").onmousedown = e => e.preventDefault();      // the notes keep the cursor
  box.addEventListener("beforetoggle", e => {
    if (e.newState !== "open") return;
    const inNotes = noting || $("notes").contains(document.activeElement);
    const lines = notes.editor.lines, end = { line: lines.length - 1, col: lines.at(-1).length };
    emojiInto = inNotes ? { range: notes.editor.selection() || { a: end, b: end } } : { tab: active };
    input.value = "";
  });
  box.addEventListener("toggle", async e => {
    if (e.newState !== "open") {
      showTools(false);
      if (emojiInto?.range) $("note-text").focus(); else active?.term.focus();
      return;
    }
    if (!touch) input.focus();
    try { emojiGroups ||= await (await fetch("/static/vendor/emoji/emoji.json")).json(); drawEmojis(); }
    catch { toast("The emoji list did not load"); }
  });
  input.oninput = () => { if (emojiGroups) drawEmojis(); };
  $("emoji-list").onclick = e => { const b = e.target.closest("button"); if (b) putEmoji(b.textContent, e.shiftKey); };
  box.addEventListener("keydown", e => {
    const all = [...$("emoji-list").querySelectorAll("button")], at = all.indexOf(document.activeElement);
    if (e.key === "Enter" && document.activeElement === input) { e.preventDefault(); if (all[0] && !e.isComposing) putEmoji(all[0].textContent, e.shiftKey); return; }
    const step = { ArrowDown: 9, ArrowUp: -9, ArrowRight: 1, ArrowLeft: -1 }[e.key];
    if (!step || at < 0 && e.key !== "ArrowDown") return;
    e.preventDefault();
    if (at < 0) all[0]?.focus(); else if (at + step < 0) input.focus(); else all[Math.min(all.length - 1, at + step)].focus();
  });
}

/* The font of the system, or Noto: 2 MB, loaded only when it is chosen. Safari can not draw its colors. */
const canNoto = () => !!window.CSS?.supports?.("font-tech(color-COLRv1)");
function drawEmojiFonts() {
  const noto = store.get("emojiFont", "") === "noto" && canNoto(), root = document.documentElement.style, h = document.createElement("h2");
  root.setProperty("--emoji", noto ? "NotoEmoji" : "SystemEmoji"); root.setProperty("--emoji-all", noto ? "NotoEmojiAll" : "SystemEmoji");
  h.textContent = "Emoji";
  $("emoji-fonts").replaceChildren(h, ...[["", "As on this device"], ...(canNoto() ? [["noto", "Noto, by Google"]] : [])].map(([id, name]) => {
    const b = button(name, "", () => { store.set("emojiFont", id); drawEmojiFonts(); });
    b.setAttribute("role", "menuitemradio"); b.setAttribute("aria-checked", (id === "noto") === noto);
    return b;
  }));
}
