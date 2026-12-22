"use strict";
// Terminal color themes. ansi = the 16 terminal colors. `bgs` = calmer versions of the
// first 8 for backgrounds. `min` = lowest allowed contrast between text and its background
// (Claude Code picks its colors for a dark terminal, so a light theme has to correct them).
const MAC_ANSI = "000000 990000 00a600 999900 0000b2 b200b2 00a6b2 bfbfbf 666666 e50000 00d900 e5e500 0000ff e500e5 00e5e5 e5e5e5";
const SOLARIZED = "073642 dc322f 859900 b58900 268bd2 d33682 2aa198 eee8d5 002b36 cb4b16 586e75 657b83 839496 6c71c4 93a1a1 fdf6e3";
const THEMES = [
  { id: "midnight", name: "Midnight", bg: "#16181d", fg: "#d9dce3", accent: "#6cb6ff", min: 3,
    ansi: "2b303b ff7b72 7ee787 e3b341 6cb6ff d2a8ff 56d4dd d9dce3 7d8494 ffa198 a5f0ae f2cc60 9ecbff e2c5ff 8be9f0 ffffff",
    bgs: "2b303b 8e2f2f 2c6e3a 7a5c10 24538a 643c8c 1f6a70 c3c8d2" },
  { id: "iterm", name: "iTerm2 Dark", bg: "#15191f", fg: "#dcdcdc", accent: "#a7abf2", min: 3,
    ansi: "14191e b43c2a 00c200 c7c400 2744c7 c040be 00c5c7 c7c7c7 686868 dd7975 58e790 ece100 a7abf2 e17ee1 60fdff ffffff" },
  { id: "pro", name: "macOS Pro", bg: "#000000", fg: "#f2f2f2", accent: "#6cb6ff", min: 3, ansi: MAC_ANSI },
  { id: "homebrew", name: "macOS Homebrew", bg: "#000000", fg: "#28fe14", accent: "#28fe14", min: 3, ansi: MAC_ANSI },
  { id: "dracula", name: "Dracula", bg: "#282a36", fg: "#f8f8f2", accent: "#bd93f9", min: 3,
    ansi: "21222c ff5555 50fa7b f1fa8c bd93f9 ff79c6 8be9fd f8f8f2 6272a4 ff6e6e 69ff94 ffffa5 d6acff ff92df a4ffff ffffff" },
  { id: "nord", name: "Nord", bg: "#2e3440", fg: "#d8dee9", accent: "#88c0d0", min: 3,
    ansi: "3b4252 bf616a a3be8c ebcb8b 81a1c1 b48ead 88c0d0 e5e9f0 4c566a bf616a a3be8c ebcb8b 81a1c1 b48ead 8fbcbb eceff4" },
  { id: "solarized-dark", name: "Solarized Dark", bg: "#002b36", fg: "#93a1a1", accent: "#268bd2", min: 3, ansi: SOLARIZED },
  { id: "contrast-dark", name: "High Contrast Dark", bg: "#000000", fg: "#ffffff", accent: "#ffe14d", min: 7,
    ansi: "000000 ff6b6b 3dff5a ffff4d 6fb3ff ff7dff 4dffff ffffff 9a9a9a ff9b9b 8dff9d ffff99 a6d0ff ffb0ff a0ffff ffffff" },
  { id: "basic", name: "macOS Basic", light: true, bg: "#ffffff", fg: "#000000", accent: "#0a60d8", min: 4.5, ansi: MAC_ANSI },
  { id: "paper", name: "Paper", light: true, bg: "#f6f7f9", fg: "#24292f", accent: "#0969da", min: 4.5,
    ansi: "24292f cf222e 116329 7d4e00 0969da 8250df 1b7c83 6e7781 57606a a40e26 1a7f37 633c01 218bff a475f9 3192aa 8c959f" },
  { id: "solarized-light", name: "Solarized Light", light: true, bg: "#fdf6e3", fg: "#586e75", accent: "#1f74b0", min: 4.5, ansi: SOLARIZED },
  { id: "contrast-light", name: "High Contrast Light", light: true, bg: "#ffffff", fg: "#000000", accent: "#0000c4", min: 7,
    ansi: "000000 a30000 006100 6b5000 0000c4 8a008a 005f6b 4a4a4a 4a4a4a a30000 006100 6b5000 0000c4 8a008a 005f6b 000000" },
];
for (const t of THEMES) for (const k of ["ansi", "bgs"]) t[k] = t[k]?.split(" ").map(c => "#" + c);

const rgb = c => [1, 3, 5].map(i => parseInt(c.slice(i, i + 2), 16));
const toHex = v => "#" + v.map(x => Math.round(x).toString(16).padStart(2, "0")).join("");
const mix = (a, b, part) => { const x = rgb(a), y = rgb(b); return toHex(x.map((v, i) => v + (y[i] - v) * part)); };
function luminance(c) {
  const [r, g, b] = rgb(c).map(v => (v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a, b) {
  const x = luminance(a), y = luminance(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}
// Move the text color toward black or white, only as far as needed.
const readableCache = new Map();
function readable(fg, bg, min) {
  const key = fg + bg + min;
  let out = readableCache.get(key);
  if (out) return out;
  out = fg;
  if (contrast(fg, bg) < min) {
    const to = contrast("#ffffff", bg) > contrast("#000000", bg) ? "#ffffff" : "#000000";
    let part = 0;
    while (contrast(out, bg) < min && part < 1) out = mix(fg, to, part = Math.min(1, part + 0.05));
  }
  if (readableCache.size > 5000) readableCache.clear();
  readableCache.set(key, out);
  return out;
}
// Colors of the page around the terminal, made from the theme.
function pageColors(t) {
  const edge = t.light ? "#000000" : "#ffffff", accent = readable(t.accent, t.bg, 4.5);
  return {
    "--bg": t.bg, "--fg": t.fg, "--accent": accent, "--on-accent": readable(t.bg, accent, 4.5),
    "--bar": t.light ? mix(t.bg, "#000000", .07) : t.bg === "#000000" ? "#161616" : mix(t.bg, "#000000", .4),
    "--field": t.light ? "#ffffff" : mix(t.bg, "#000000", .4),
    "--line": mix(t.bg, edge, t.min >= 7 ? .55 : t.light ? .2 : .14),
    "--dim": readable(mix(t.fg, t.bg, .35), mix(t.bg, edge, .1), t.min >= 7 ? 7 : 4.5),
    "--tab-bg": mix(t.bg, edge, t.light ? .1 : .02), "--tab-on": t.light ? t.bg : mix(t.bg, edge, .12),
    "--hover": mix(t.bg, edge, .09), "--panel": t.light ? t.bg : mix(t.bg, edge, .05),
    "--warn-bg": t.light ? "#ffe3e0" : "#4a2b2b", "--error": readable("#ff6b6b", t.bg, 4.5),
  };
}
if (typeof module !== "undefined") module.exports = { THEMES, contrast, readable, pageColors, mix };
