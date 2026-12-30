"""Makes static/vendor/emoji/emoji.json, the list of the emoji button, from files of Unicode:
  https://unicode.org/Public/emoji/latest/emoji-test.txt
  cldr-json: cldr-annotations-full/annotations/{en,fa}/annotations.json, as en-annotations.json and fa-annotations.json
Run: python tools/emoji_list.py <folder with these files>"""
import json, re, sys
from pathlib import Path

NEWEST = 15.1       # newer ones are still missing on many devices
folder, out = Path(sys.argv[1]), Path(__file__).parent.parent / "src/webterm/static/vendor/emoji/emoji.json"
known = [json.loads((folder / f"{l}-annotations.json").read_text(encoding="utf-8"))["annotations"]["annotations"] for l in ("en", "fa")]
groups = []
for line in (folder / "emoji-test.txt").read_text(encoding="utf-8").splitlines():
    if line.startswith("# group: "):
        groups.append([line[9:], []])
    m = re.match(r"([0-9A-F ]+); fully-qualified +# \S+ E([\d.]+) (.+)", line)
    if not m or float(m[2]) > NEWEST or "skin tone" in m[3]:
        continue
    sign = "".join(chr(int(c, 16)) for c in m[1].split())
    words = []
    for names in known:
        a = names.get(sign) or names.get(sign.replace("\ufe0f", "")) or {}
        words += a.get("tts", []) + a.get("default", [])
    words = dict.fromkeys(w for text in words for w in text.lower().split() if w not in m[3].lower().split())
    groups[-1][1].append([sign, m[3], " ".join(words)])
groups = [g for g in groups if g[1]]
out.write_text(json.dumps(groups, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
print(sum(len(g[1]) for g in groups), "emoji,", out.stat().st_size, "bytes")
