# WebTerm

> **In loving memory of [Saber Rastikerdar](https://github.com/rastikerdar) (صابر راستی‌کردار, 1986–2023)**, who designed Vazirmatn, Sahel, Samim, Shabnam, Parastoo, Gandom, Tanha, Nahid and Vazir Code, and gave them all to the world for free. Every Persian word in WebTerm is written with one of these fonts. Thank you, Saber.

**Claude Code in your browser, with voice typing and real right-to-left text, from your laptop or your phone.**

I made WebTerm for my own daily work with [Claude Code](https://claude.com/claude-code). It runs on the machine where your code is and opens your **tmux** sessions as tabs. Close the page and Claude keeps working; on a server, you can close the laptop too. Everything is there when you come back, **even after the server reboots**: your sessions open again with their windows, panes and folders, and Claude Code continues the same conversations.

<div dir="rtl">

**کلاد کد توی مرورگر، با تایپ صوتی و فارسیِ درست و راست‌چین، روی لپ‌تاپ و گوشی.**

اگه با Claude Code فارسی حرف می‌زنی، می‌دونی که ترمینال‌های معمولی متن فارسی رو به‌هم‌ریخته و برعکس نشون می‌دن. WebTerm برای همین ساخته شده:

- **فارسی درست خونده می‌شه**، حتی وسط جدول و توی جمله‌هایی که انگلیسی هم دارن
- **به‌جای تایپ، حرف بزن**؛ فارسیِ قاطی با انگلیسی رو هم می‌فهمه
- **۹ فونت فارسی** از زنده‌یاد صابر راستی‌کردار
- **صفحه رو ببند، کارت ادامه داره**؛ Claude روی سرور کار می‌کنه و وقتی برگردی همه‌چیز سر جاشه
- **حتی اگه سرور ریبوت بشه، سشن‌هات برمی‌گردن**؛ با همون پنجره‌ها و پوشه‌ها، و Claude Code همون گفتگوها رو ادامه می‌ده

[نصب](#install) فقط یه دستوره.

</div>

![WebTerm](https://raw.githubusercontent.com/MortyTech/WebTerm/main/docs/dark.png)

## Speak instead of typing

Press the microphone and speak: the words appear at once, and the tidy text goes where you were typing, in Claude Code, a shell or your notes. You send it yourself.

![Voice typing](https://raw.githubusercontent.com/MortyTech/WebTerm/main/docs/voice.png)

- **It understands mixed speech**, such as a Persian sentence full of English technical words
- **It tidies up**: no "um"s, and when you correct yourself ("port 8080, no, sorry, 7443") only the correction stays
- **Click** and speak; it ends by itself after a pause of two seconds. Or **hold the button** like a walkie-talkie and let go at the end. `Esc` throws the recording away
- **Free to use** with your own key from Google

**Set it up once:** press the microphone. WebTerm shows where to create a free Gemini key ([Google AI Studio](https://aistudio.google.com/apikey), no billing needed) and where to paste it. In a terminal, `webterm voice` does the same, and an empty key turns it off. The key stays on your machine, in `~/.webterm/gemini-key`.

Your voice goes to Google's Gemini. The free tier has limits, and Google may use what you say to improve its products, so don't speak secrets. Browsers allow the microphone only over HTTPS or on `localhost`.

<div dir="rtl">

### تایپ صوتی

دکمهٔ میکروفون رو بزن و حرف بزن. کلمه‌ها همون لحظه دیده می‌شن و آخرش متن مرتب‌شده همون‌جایی نوشته می‌شه که داشتی تایپ می‌کردی: توی Claude Code، ترمینال یا یادداشت‌ها. فرستادنش (Enter) با خودته.

مثلاً اگه بگی:

> خب، اِم، ببین، برو توی کانفیگ nginx، پورت رو بذار ۸۰۸۰... نه نه، ببخشید، بذارش ۷۴۴۳

این نوشته می‌شه:

> ببین، برو توی کانفیگ nginx، پورت رو بذار 7443.

- **یه کلیک:** حرف بزن؛ بعد از دو ثانیه سکوت خودش تموم می‌شه
- **نگه داشتن دکمه:** مثل واکی‌تاکی؛ وقتی ول کنی متن نوشته می‌شه
- **`Esc`:** ضبط رو دور می‌ریزه

**راه‌اندازی، فقط یک بار:** اولین بار که دکمه رو بزنی، یه پنجره باز می‌شه. از [Google AI Studio](https://aistudio.google.com/apikey) یه کلید رایگان بگیر و همون‌جا paste کن. لازم نیست billing رو فعال کنی. کلید فقط روی دستگاه خودت می‌مونه.

صدات برای تبدیل به متن به Gemini گوگل می‌ره. نسخهٔ رایگان سقف داره و گوگل ممکنه از حرف‌هات برای بهتر کردن محصولاتش استفاده کنه، پس رمز و چیز محرمانه نگو. مرورگرها میکروفون رو فقط روی HTTPS یا `localhost` اجازه می‌دن.

</div>

## Made for Claude Code

- **See what every session is doing**: each tab shows whether Claude is working, has finished or needs your answer
- **A message box like any text field**: in Claude Code's box, select with the mouse to copy, delete or type over it. Cmd+A (Ctrl+A) takes all of it
- **Correct a message before you send it**: one button repairs the spelling, half-spaces and punctuation of what you wrote in Claude Code's box, in Persian and English. Your tone, commands and file names stay, and pressing it again puts your own text back. It uses the same free Gemini key as [voice typing](#speak-instead-of-typing), so the message goes to Google: leave secrets out
- **Your plan at a glance**: how much of the 5-hour and weekly limits is used, at the top, with the time until it resets
- **Alerts with sound** when Claude finishes or asks something
- **Conversations come back after a reboot**, together with their tabs, windows, panes and folders. Claude waits for your next message and does not go on with half-done work by itself; other programs that were running are not started again
- **One name**: double-click a tab to rename it, and the Claude Code session in it gets the same name
- **Paste or drop a screenshot**, also from a phone, and its path goes into your message
- **The mouse and keys just work**: clicks and scrolling reach Claude Code, and `Shift+Enter` starts a new line without any setup

## Right-to-left text that reads correctly

- Persian, Arabic and Hebrew start on the right, English stays on the left, and **mixed lines** read correctly, also inside tables and while you type
- Switches and paths such as `--output` and `~/reports/` keep their signs on the correct side in a Persian sentence
- **9 Persian fonts** by Saber Rastikerdar
- **A check of your Persian** in the message box of Claude Code: wrong spaces, signs and Arabic letters get a color while you write. Off until you turn it on in the palette menu. It only looks at the text, never changes it

<div dir="rtl">

### فارسی و راست‌چین

- خط‌های فارسی از راست شروع می‌شن و انگلیسی‌ها از چپ؛ جمله‌های قاطی هم درست خونده می‌شن، حتی توی جدول و موقع تایپ
- سوییچ‌ها و مسیرها، مثل `--output` و `~/reports/`، وسط جملهٔ فارسی به‌هم نمی‌ریزن
- **اصلاح متن:** قبل از فرستادن پیام به Claude Code، یه دکمه غلط‌های املایی، نیم‌فاصله‌ها و نشانه‌ها رو درست می‌کنه. لحنت، دستورها و اسم فایل‌ها عوض نمی‌شن و اگه دوباره بزنیش متن خودت برمی‌گرده. با همون کلید رایگان Gemini کار می‌کنه و متن به گوگل می‌ره، پس رمز توش نباشه
- غلط‌یاب فارسی برای کادر پیام Claude Code: فاصله و نیم‌فاصلهٔ جاافتاده، ویرگول و نقطهٔ نابه‌جا و حروف عربی موقع نوشتن رنگی می‌شن. از آیکون پالت روشنش کن (Check Persian in the message box)
- فونت، تم و راست‌چین بودن رو از آیکون پالت بالای صفحه عوض کن

</div>

![The font menu](https://raw.githubusercontent.com/MortyTech/WebTerm/main/docs/fonts.png)

## Search the whole session

The magnifier finds text in everything the session still has, not only what is on the screen, with a count and buttons for the older and the newer match (`Enter` and `Shift+Enter`). In Claude Code it works through Claude's own search, so the screen changes to the full transcript while you search; it reaches back to the last time the conversation was compacted. Everywhere else it searches the history of tmux, 2000 lines unless you set another `history-limit`. `Esc` brings you back, with a half-written message still in its place.

## Notes next to your work

The notebook button opens one simple page for your own notes. It saves while you write, in a plain text file (`~/.webterm/notes.txt`) on the machine where WebTerm runs, so the same notes are there on your laptop and your phone. Select something and press the struck S (or `Ctrl`/`⌘`+`Shift`+`X`) to strike it out; without a selection it takes the line. In the file that is `~~text~~`, as in Markdown. The page uses the font, size and theme of the terminal, with the same right-to-left text. Tables and drawings copied from Claude Code keep their shape; put anything else that must keep its columns between two lines with ` ``` `.

Press the pin in it to keep the notes on top, in a small window over every session. Drag its bar to move it and its sides to resize it; click the bar to give it a color, like a sticky note. It has its own text size and opacity.

![Notes](https://raw.githubusercontent.com/MortyTech/WebTerm/main/docs/notes.png)

## A good terminal for everything else

- **Tabs** for tmux sessions: `Ctrl+1` to `Ctrl+9`, drag to reorder; when they don't all fit, turn the mouse wheel over them or drag a tab to an end to scroll; right-click to rename or color one
- **Tabs side by side**: choose two or three columns or another layout in the bar and pick a tab for each part, or drag a tab down onto a side of the page; drag the line between them to resize
- **Pinned tabs** stay first and never move, and can't be closed by accident
- **Selecting text copies it**, and the highlight stays on its text while you scroll. Scroll while dragging to take more; hold `Alt` (`Option` on a Mac) to select a rectangle
- **Emoji** from a button, with a search in English and Persian; drawn as on your device, or everywhere the same with Google's Noto
- **12 themes**, light and dark, with readable colors in each
- **Works on phones**: extra keys (Esc, Tab, Ctrl, arrows), swipe to scroll (sideways too, for the wide tables of Claude Code), add to the home screen

**On a phone:**

<img src="https://raw.githubusercontent.com/MortyTech/WebTerm/main/docs/phone.png" width="300" alt="WebTerm on a phone, dark theme"> <img src="https://raw.githubusercontent.com/MortyTech/WebTerm/main/docs/phone-light.png" width="300" alt="WebTerm on a phone, light theme">

## Install

You need Python 3.10 or newer and tmux.

**Linux and macOS**, with [uv](https://docs.astral.sh/uv/) or pipx

```sh
uv tool install https://github.com/MortyTech/WebTerm/archive/refs/heads/main.zip
# or: pipx install https://github.com/MortyTech/WebTerm/archive/refs/heads/main.zip
webterm
```

**Android**, in [Termux](https://f-droid.org/packages/com.termux/)

```sh
pkg install python tmux
pip install https://github.com/MortyTech/WebTerm/archive/refs/heads/main.zip
webterm
```

The first start asks for a password. Then open <http://localhost:7443>.

<div dir="rtl">

### نصب

پایتون 3.10 یا جدیدتر و tmux لازم داری. دستور مخصوص سیستم خودت رو از بالا بزن (لینوکس و مک با `uv` یا `pipx`، اندروید توی Termux) و بعد `webterm` رو اجرا کن. بار اول یه رمز ازت می‌خواد؛ بعدش <http://localhost:7443> رو باز کن.

اگه می‌خوای بعد از هر ریبوت خودش بالا بیاد و سشن‌هات رو برگردونه، `webterm install` رو بزن. بعد از ریبوت، Claude با همون گفتگو باز می‌شه ولی منتظر پیام تو می‌مونه و کار نصفه رو خودش ادامه نمی‌ده. برنامه‌های دیگه‌ای که در حال اجرا بودن هم دوباره اجرا نمی‌شن. برای باز کردنش از یه دستگاه دیگه، [این بخش](#open-it-from-another-device) رو بخون.

</div>

**Update** to the newest version with one of these, then start `webterm` again:

```sh
uv tool install --reinstall https://github.com/MortyTech/WebTerm/archive/refs/heads/main.zip
pipx install --force https://github.com/MortyTech/WebTerm/archive/refs/heads/main.zip
pip install --force-reinstall --no-deps https://github.com/MortyTech/WebTerm/archive/refs/heads/main.zip   # Termux
```

## Use

| Command | |
|---|---|
| `webterm` | Start it here. `Ctrl+C` stops WebTerm, not your sessions. |
| `webterm --open` | Also open the browser |
| `webterm --listen localhost:9000` | Use another address on this device (remembered) |
| `webterm --listen 0.0.0.0:9000` | Also let other devices connect; read [this](#open-it-from-another-device) first |
| `webterm --no-password` | Don't ask for a password (remembered); `--password` asks again |
| `webterm install` | Start now and at every boot or login (systemd, launchd or Termux:Boot) |
| `webterm uninstall` | Undo that |
| `webterm password` | Change the password |
| `webterm voice` | Set the Gemini key for [voice typing](#speak-instead-of-typing) and for correcting a message; an empty one turns both off |

`webterm install` takes the same options, for example `webterm install --no-password`. Without a password, everyone who can reach the page can run commands as you: every user of this device, and with `--listen 0.0.0.0` or a proxy also other devices. Open it by its IP or as `localhost` then; other names are refused, except through `--behind-https`, so that no website can reach your terminal.

To end a session for good, choose **End** in the `+` menu or type `exit` in it. It is forgotten after about two minutes and does not come back after a reboot. The `×` on a tab only closes the tab.

Settings, images and the list of sessions are in `~/.webterm`.

### Android notes

- Android stops apps in the background. Run `termux-wake-lock` and turn off battery optimization for Termux.
- `webterm install` needs the [Termux:Boot](https://f-droid.org/packages/com.termux.boot/) app, opened once.
- In Chrome, use **Add to Home screen** to open WebTerm like an app.

## Open it from another device

WebTerm is a full shell on your machine, so it only listens on the device itself unless you say otherwise. To reach it from elsewhere, use one of these:

- **SSH tunnel:** `ssh -L 7443:localhost:7443 you@server`, then open <http://localhost:7443>.
- **Directly, in a network you trust** such as your VPN: `webterm --listen 0.0.0.0:7443` accepts connections on every address of the device; give one IP instead of `0.0.0.0` to use only that one. This is plain HTTP: your password and everything you type can be read on the way, so don't use it on the open internet. Browsers also allow the microphone, notifications and the Paste key only over HTTPS. `webterm --listen localhost:7443` closes it again.
- **HTTPS proxy:** start it once with `webterm --behind-https` and put nginx, Caddy or similar in front. Limit who can connect, for example to your VPN address.

```nginx
server {
    listen 443 ssl;
    server_name terminal.example.com;
    # ssl_certificate ...; ssl_certificate_key ...;
    allow 203.0.113.7;   # your address
    deny all;
    client_max_body_size 25m;
    location / {
        proxy_pass http://127.0.0.1:7443;
        proxy_http_version 1.1;
        proxy_set_header Host $http_host;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_read_timeout 1h;
    }
}
```

## Development

```sh
pip install -e . pytest
pytest tests                    # needs tmux
node --test tests/static.test.js
python tests/browser.py         # needs playwright and Chromium
python tests/notes.py           # the notes; also: firefox, webkit
python tests/voice.py           # voice typing, with an imitation of Gemini; also: firefox
python tests/emoji.py           # the emoji button; also: firefox, webkit
python tests/check.py           # the check of Persian in the message box; also: firefox, webkit
python tests/correct.py         # the button that corrects a message, with an imitation of Gemini; also: firefox, webkit
python tests/mac_keys.py        # the keys that move windows on a Mac
python tests/reconnect.py       # the line about a lost connection
python tests/screenshots.py docs   # draws the pictures above again
```

## License

MIT. Includes [xterm.js](https://xtermjs.org) (MIT) and Persian fonts by [Saber Rastikerdar](https://github.com/rastikerdar); each font's license is next to it in `src/webterm/static/vendor`. Also includes Noto Color Emoji by Google (OFL), [Dorost](https://github.com/artlesshand/dorost-font) by Farzan Balkani (OFL, its word data CC BY-SA 4.0) and the emoji list of Unicode (Unicode License).

WebTerm is an independent project, not made or endorsed by Anthropic.
