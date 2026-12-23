"""Behaves like the message box of Claude Code: selects with the mouse, copies into tmux, and Backspace
deletes the selection. Typing goes next to a selection, as in the real one."""
import os, re, subprocess, sys, termios, tty

text, at, mark, press, escapes = "", 0, None, 0, 0
termios.tcgetattr(0)
tty.setraw(0)
sys.stdout.write("\x1b[?1049h\x1b[?1003h\x1b[?1006h")
while True:
    a, b = sorted(mark) if mark else (0, 0)
    shown = text[:a] + "\x1b[48;5;24m" + text[a:b] + "\x1b[49m" + text[b:] if mark else text or "\x1b[2mTry something\x1b[0m"
    sys.stdout.write(f"\x1b[H\x1b[2Jan answer to copy\r\n{'─' * 60}\r\n❯ {shown}\r\n{'─' * 60}\r\n  footer\x1b[3;{at + 3}H")
    sys.stdout.flush()
    data = os.read(0, 4096).decode()
    escapes = 0 if data.strip("\x1b") else escapes + len(data)      # tmux may send two at once
    if escapes >= 2 or data == "\x03":
        text, at, mark, escapes = "", 0, None, 0
        continue
    for button, x, up, key in re.findall(r"\x1b\[<(\d+);(\d+);\d+([Mm])|(\x1b\[20[01]~|[^\x1b])", data):
        spot = max(0, min(len(text), int(x or 0) - 3))
        if button == "0" and up == "M":
            press, at, mark = spot, spot, None
        elif button == "32":
            mark = (min(press, spot), min(len(text), max(press, spot) + 1))
        elif button == "0" and mark:
            at = mark[1]
            subprocess.run(["tmux", "load-buffer", "-"], input=text[mark[0]:mark[1]].encode())
        elif key == "\x7f":
            a, b = mark or (max(0, at - 1), at)
            text, at, mark = text[:a] + text[b:], a, None
        elif key == "\x15":
            text, at, mark = text[at:], 0, None
        elif key == "\x0b":
            text, mark = text[:at], None
        elif key >= " " and len(key) == 1:
            text, at, mark = text[:at] + key + text[at:], at + 1, None
