"""Correcting a message without the network: an imitation of Gemini answers."""
import json

import pytest

from webterm import correct, voice
from test_server import app  # noqa: F401
from test_voice import gemini  # noqa: F401


def says(text):
    return {"candidates": [{"content": {"parts": [{"text": "hm", "thought": True}, {"text": json.dumps({"text": text})}]}}]}


def test_correct(gemini):
    asked, answers = gemini
    answers.append(says("در واقع main.py\x1b رو ببین"))
    assert correct.correct("در واقه main.py رو ببین") == "در واقع main.py رو ببین"
    assert asked[0][0] == "gemini-3-flash-preview" and "در واقه" in asked[0][1]["contents"][0]["parts"][0]["text"]


@pytest.mark.parametrize("old, new, same", [
    ("چرا 502 میده", "چرا ۵۰۲ می‌ده", False), ("لاگ nginx درصته؟", "لاگ nginx درسته؟", True), ("برو", "رفتم و همه چیز را برایت درست کردم", False),
    ("git push --force بزن", "git push بزن", False), ("الف\nب", "الف ب", False), ("teh file main.py", "the file main.py", True), ("(nginx) ،بعد", "(nginx)، بعد", True)])
def test_only_mistakes_change(old, new, same):
    assert correct.same_message(old, new) == same


def test_second_model_and_errors(gemini):
    asked, answers = gemini
    answers += [says("چرا ۵۰۲ میده"), says("چرا 502 می‌ده")]
    assert correct.correct("چرا 502 میده") == "چرا 502 می‌ده"
    answers += [says("یک شعر"), says("یک شعر دیگر که خیلی بلند است")]
    with pytest.raises(voice.VoiceError, match="stays as it is"):
        correct.correct("یه شعر 1 بنویس")
    answers.append((403, "{}"))
    with pytest.raises(voice.KeyProblem):
        correct.correct("سلام")


def test_route(app):
    assert app.call("POST", "/api/correct", {"text": "سلام"})[0] == 401
    app.login()
    status, data, _ = app.call("POST", "/api/correct", {"text": "سلام"})
    assert status == 502 and json.loads(data)["key"]
    for bad in ({"text": " "}, {"text": "س" * 9000}, {}):
        assert app.call("POST", "/api/correct", bad)[0] == 400
