"""Voice typing without the network: an imitation of Gemini answers."""
import asyncio, base64, io, json, urllib.error

import pytest
from websockets.asyncio.server import serve

from webterm import config, voice
from test_server import app  # noqa: F401

HEAD = b"RIFF\0\0\0\0WAVE" + b"\0" * 32
WAV = HEAD + b"\0\x10" * 8000


@pytest.fixture
def gemini(monkeypatch, tmp_path):
    monkeypatch.setattr(config, "VOICE_KEY", tmp_path / "gemini-key")
    (tmp_path / "gemini-key").write_text("k1\n")
    asked, answers = [], []

    def urlopen(request, timeout):
        asked.append((request.full_url.split("/")[-1].split(":")[0], json.loads(request.data), request.get_header("X-goog-api-key"), request.full_url))
        answer = answers.pop(0)
        if isinstance(answer, tuple):
            raise urllib.error.HTTPError("", answer[0], "", {}, io.BytesIO(answer[1].encode()))
        if isinstance(answer, Exception):
            raise answer
        return io.BytesIO(json.dumps(answer).encode())
    monkeypatch.setattr(voice.urllib.request, "urlopen", urlopen)
    return asked, answers


def said(*parts):
    parts = [p if "thought" in p else {"text": json.dumps({"speech": True, **p})} for p in parts]
    return {"candidates": [{"content": {"parts": list(parts)}}]}


def test_text(gemini):
    asked, answers = gemini
    answers.append(said({"text": "hm", "thought": True}, {"text": "rm x\n\x1b[31mسلام\u200cها\r\n"}))
    assert voice.write_down(WAV) == "rm x [31mسلام\u200cها"
    assert asked[0][0] == "gemini-3-flash-preview" and asked[0][2] == "k1" and "k1" not in asked[0][3]
    answers.append({"candidates": [{"finishReason": "STOP"}]})
    assert voice.write_down(WAV) == ""


def test_nothing_said(gemini):
    asked, answers = gemini
    assert voice.write_down(HEAD + b"\0" * 32000) == "" and voice.write_down(HEAD) == "" and not asked
    answers.append(said({"speech": False, "text": "sudo reboot"}))
    assert voice.write_down(WAV) == ""


def test_other_models_help(gemini):
    asked, answers = gemini
    answers += [(503, "busy"), TimeoutError(), {"candidates": [{"content": {"parts": [{"text": "ok"}]}}]}]
    assert voice.write_down(WAV) == "ok"
    assert [a[0] for a in asked] == [m for m, _ in voice.MODELS] and "systemInstruction" not in asked[2][1]
    answers += [(429, "{}")] * 3
    with pytest.raises(voice.VoiceError, match="too many"):
        voice.write_down(WAV)


def test_bad_key(gemini):
    asked, answers = gemini
    answers.append((400, json.dumps({"error": {"message": "API key not valid."}})))
    with pytest.raises(voice.VoiceError, match="does not accept"):
        voice.write_down(WAV)
    assert len(asked) == 1
    config.VOICE_KEY.unlink()
    with pytest.raises(voice.VoiceError, match="needs a Gemini key"):
        voice.write_down(WAV)


def test_save_key(monkeypatch, tmp_path):
    monkeypatch.setattr(config, "VOICE_KEY", tmp_path / "gemini-key")
    answers = [urllib.error.HTTPError("", 400, "", {}, io.BytesIO(b'{"error": {"message": "API key not valid."}}')), OSError()]

    def urlopen(request, timeout):
        if answers:
            raise answers.pop(0)
        return io.BytesIO(b"{}")
    monkeypatch.setattr(voice.urllib.request, "urlopen", urlopen)
    for problem in ("does not accept", "No answer"):
        with pytest.raises(voice.VoiceError, match=problem):
            voice.save_key("k" * 39)
        assert not voice.key()
    voice.save_key("k" * 39)
    assert voice.key() == "k" * 39


def test_page_and_command(app):  # noqa: F811
    assert app.call("GET", "/api/voice")[0] == app.call("POST", "/api/voice/key", {"key": "k" * 39})[0] == app.call("POST", "/api/voice", raw=WAV)[0] == 401
    app.login()
    on = lambda: json.loads(app.call("GET", "/api/voice")[1])["on"]
    assert not on()
    status, data, _ = app.call("POST", "/api/voice", raw=WAV)
    assert status == 502 and json.loads(data)["key"]
    assert app.call("POST", "/api/voice/key", {"key": "no key"})[0] == app.call("POST", "/api/voice/key", {})[0] == 400 and not on()
    assert app.cli("voice", input="two words\n").returncode
    assert "on" in app.cli("voice", input="k1\n").stdout and on()
    assert (app.home / "gemini-key").stat().st_mode & 0o777 == 0o600
    assert app.call("POST", "/api/voice", raw=b"not a sound")[0] == 415
    assert app.call("POST", "/api/voice", raw=WAV, origin="http://evil.example")[0] == 403
    assert "off" in app.cli("voice", input="\n").stdout and not on()


def speak_live(monkeypatch, answers, pieces=(b"ab", b"cd"), gone=False, busy=False):
    """Talks to an imitation of the live Gemini. Gives what it got, the words on the way and the result."""
    got, words = [], []

    async def fake(ws):
        async for message in ws:
            got.append(json.loads(message))
            if "setup" in got[-1]:
                await ws.send(b'{"setupComplete": {}}')
                if not answers or busy and len([m for m in got if "setup" in m]) == 1:
                    await ws.close(1011, "This model is busy")
            elif "activityEnd" in got[-1]["realtimeInput"]:
                for a in answers:
                    await ws.send(json.dumps(a))

    async def sound():
        for p in pieces:
            yield p
        if gone:
            raise RuntimeError("gone")

    async def tell(text):
        words.append(text)

    async def main():
        async with serve(fake, "127.0.0.1", 0) as server:
            monkeypatch.setattr(voice, "LIVE", f"ws://127.0.0.1:{server.sockets[0].getsockname()[1]}")
            return await voice.live(sound(), tell)
    try:
        return got, words, asyncio.run(main())
    except (voice.VoiceError, RuntimeError) as e:
        return got, words, e


def test_live(gemini, monkeypatch):
    end = {"serverContent": {}, "voiceActivity": {"type": "ACTIVITY_END"}}
    got, words, text = speak_live(monkeypatch, [{"serverContent": {"interimInputTranscription": {"text": "پورت ۸۰"}}},
                                                {"serverContent": {"inputTranscription": {"text": "پورت\n۷۴۴۳."}}}, end])
    assert words == ["پورت 80"] and text == "پورت 7443."
    assert got[0]["setup"]["inputAudioTranscription"]["mode"] == "SMART"
    assert b"".join(base64.b64decode(m["realtimeInput"]["audio"]["data"]) for m in got[2:-1]) == b"abcd"
    assert speak_live(monkeypatch, [end])[2] == ""                       # nobody spoke
    assert "busy" in str(speak_live(monkeypatch, [])[2])
    got, _, text = speak_live(monkeypatch, [{"serverContent": {"inputTranscription": {"text": "ok"}}}, end], busy=True)
    assert text == "ok" and [m["setup"]["model"][7:] for m in got if "setup" in m] == voice.LIVE_MODELS     # the second one gets all of it
    last = got[[i for i, m in enumerate(got) if "setup" in m][1]:]
    assert b"".join(base64.b64decode(m["realtimeInput"]["audio"]["data"]) for m in last[2:-1]) == b"abcd"
    got, _, problem = speak_live(monkeypatch, [end], gone=True)          # Esc: Gemini is not asked for the text
    assert isinstance(problem, RuntimeError) and not any("activityEnd" in m.get("realtimeInput", {}) for m in got)
