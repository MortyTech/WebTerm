"use strict";
// tmux and the page must agree on how many columns an emoji takes. If not, the emoji is cut in half
// and the rest of its line stands one column off. xterm.js counts every emoji as one column, so this
// counts them the way tmux does. Several signs can make one emoji:
//   ⚠ + "show as emoji"     two columns since tmux 3.5, one before. tmux 3.4 sends one
//                            and a blank: app.js puts the two together
//   👍 + skin color          one emoji since tmux 3.4, two before
//   two flag letters        one flag of two columns
//   👨 + joiner + 💻         one emoji since tmux 3.3, two before
const JOINER = 0x200d, AS_EMOJI = 0xfe0f, JOINED = 1, FLAG = 2;
const isFlagLetter = c => c >= 0x1f1e6 && c <= 0x1f1ff;
const isSkin = c => c >= 0x1f3fb && c <= 0x1f3ff;
class EmojiWidths {
  constructor(base, tmux) { this.base = base; this.tmux = tmux; this.version = "tmux-" + tmux; }
  wcwidth(c) {
    if (c >= 0x231a && !isFlagLetter(c) && /\p{Emoji_Presentation}/u.test(String.fromCodePoint(c))) return 2;
    return isFlagLetter(c) ? 1 : this.base.wcwidth(c);
  }
  // xterm.js packs what it must know about a sign into one number: state, width, joins the one before.
  charProperties(c, before) {
    const width = before >> 1 & 3, state = before >> 3, pack = (s, w, join) => s << 3 | w << 1 | (join ? 1 : 0);
    if (width) {
      if (c === AS_EMOJI) return pack(0, this.tmux >= 305 ? 2 : width, true);
      if (c === JOINER) return pack(JOINED, width, true);
      if (width === 2 && (state === JOINED && this.tmux >= 303 && this.wcwidth(c) || isSkin(c) && this.tmux >= 304)) return pack(0, 2, true);
    }
    if (state === FLAG && isFlagLetter(c)) return pack(0, 2, true);
    const w = this.wcwidth(c);
    return w || !width ? pack(isFlagLetter(c) ? FLAG : 0, w, false) : pack(0, width, true);
  }
}
function useTmuxWidths(term, tmux) {
  const service = term._core.unicodeService, widths = new EmojiWidths(service._providers["6"], tmux);
  term.unicode.register(widths);
  term.unicode.activeVersion = widths.version;
}
if (typeof module !== "undefined") module.exports = { EmojiWidths };
