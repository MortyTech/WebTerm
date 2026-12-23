"""The notes: one text file, the same on every device."""
import hashlib
import os
import time

NOTES_MAX = 1024 * 1024
KEEP_DAYS = 14


def version(text):
    return hashlib.sha256(text.encode()).hexdigest()[:16]


def read(path):
    try:
        text = path.read_bytes().decode("utf-8", "replace")      # keeps every line end as it is
    except FileNotFoundError:
        text = ""
    return {"text": text, "version": version(text)}


def private_write(path, text):
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    with open(os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), "w", encoding="utf-8", newline="") as f:
        f.write(text)
        f.flush()
        os.fsync(f.fileno())
    tmp.replace(path)


def save(path, text, base):
    """The new version, or None when the notes are no longer the ones (base) that were edited."""
    old = read(path)
    if old["version"] != base and old["text"] != text:
        return None
    # Before the first change of a day, keep the notes as they were.
    daily = path.with_name(f"{path.stem}-{time.strftime('%Y-%m-%d')}{path.suffix}")
    if old["text"].strip() and old["text"] != text and not daily.exists():
        private_write(daily, old["text"])
        for extra in sorted(path.parent.glob(f"{path.stem}-????-??-??{path.suffix}"))[:-KEEP_DAYS]:
            extra.unlink(missing_ok=True)
    if old["text"] != text:
        private_write(path, text)
    return version(text)
