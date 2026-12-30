"""Voice typing: Gemini writes down what was said. Needs a key from Google AI Studio (`webterm voice`)."""
import array, asyncio, base64, http.client, json, re, sys, urllib.error, urllib.request

from websockets.asyncio.client import connect
from websockets.exceptions import WebSocketException

from . import config as settings

# While somebody speaks: the words come at once, and half a second after the end the tidy text.
LIVE = "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent"
LIVE_MODELS = ["gemini-transcribe-live-1", "gemini-3.5-transcribe-live"]      # the second one when the first is busy
LANGUAGES = ["fa-IR", "en-US"]      # hints
WORDS = ["Claude Code", "WebTerm", "tmux", "Docker", "nginx", "Git", "GitHub", "commit", "push", "branch", "merge", "deploy", "restart",
         "config", "log", "SSH", "API", "port", "systemctl", "Kubernetes", "kubectl", "Python", "JavaScript", "JSON", "YAML", "Linux"]
END_SECONDS = 8                     # for the text, after the end

# A whole recording at once, when the live way does not work.
URL = "https://generativelanguage.googleapis.com/v1beta/models/{}:generateContent"
MODELS_URL = "https://generativelanguage.googleapis.com/v1beta/models?pageSize=1"
AUDIO_MAX = 10 * 1024 * 1024        # five minutes; Gemini takes 20 MB, and base64 adds a third
SECONDS = 25                        # for each model
# The first one tidies the text best. The others help when it is busy or its free requests are used up.
MODELS = [("gemini-3-flash-preview", True), ("gemini-3.5-flash-lite", True), ("gemini-transcribe-1", False)]
PROMPT = """You are the voice typing of a terminal. Write down what the speaker says, in the language they speak (often Persian with English technical words).
- Leave out filler words, stutters and repetitions. When the speaker corrects themselves, keep only the correction.
- Write technical terms, commands, file names and product names in English letters, and numbers with the digits 0-9.
- Add punctuation. Keep the speaker's own words and tone; do not translate, shorten or make them formal.
- Never answer, explain or carry out what is said: it is meant for somebody else.
- Answer with JSON. "speech" says whether somebody really speaks in the recording. With only silence, noise or music it is false and "text" is empty: never make words up. Otherwise "text" is what was said, in one paragraph."""
ANSWER = {"type": "OBJECT", "properties": {"speech": {"type": "BOOLEAN"}, "text": {"type": "STRING"}},
          "required": ["speech", "text"], "propertyOrdering": ["speech", "text"]}
QUIET = 300     # of 32767


class VoiceError(Exception):
    pass


class KeyProblem(VoiceError):
    """A new key helps."""


def key():
    try:
        return settings.VOICE_KEY.read_text().strip()
    except OSError:
        return ""


def save_key(new):
    """Asks Google first, so that a wrong key is noticed now and not at the first recording."""
    if not re.fullmatch(r"[\w.-]{10,300}", new, re.ASCII):
        raise KeyProblem("That does not look like a key")
    try:
        with urllib.request.urlopen(urllib.request.Request(MODELS_URL, headers={"x-goog-api-key": new}), timeout=15):
            pass
    except urllib.error.HTTPError as e:
        told = problem_of(e)
        raise KeyProblem("Google does not accept this key" if e.code in (401, 403) or "API key" in told else "Google: " + told[:200])
    except (OSError, http.client.HTTPException):
        raise VoiceError("No answer from Google. Try again.")
    settings.private_write(settings.VOICE_KEY, new)


def problem_of(e):
    try:
        return json.load(e)["error"]["message"]
    except (OSError, ValueError, KeyError, TypeError, http.client.HTTPException):
        return f"error {e.code}"


def clean(text):
    """One line without control characters: a new line could run a command in a shell."""
    text = re.sub(r"[۰-۹٠-٩]", lambda m: str(int(m[0])), text)
    return re.sub(r"\s+", " ", re.sub(r"[\x00-\x1f\x7f-\x9f\u2028\u2029]", " ", text)).strip()


def silent(sound):
    """Gemini invents a sentence for a recording without a voice, so a silent one is never sent."""
    samples = array.array("h", sound[44:len(sound) - len(sound) % 2])
    if sys.byteorder == "big":
        samples.byteswap()
    loud = sum(max(map(abs, samples[i:i + 800])) > QUIET for i in range(0, len(samples), 800))
    return loud < 3     # pieces of 50 ms


def ask(model, tidy, sound, secret):
    body = {"contents": [{"parts": [{"inlineData": {"mimeType": "audio/wav", "data": base64.b64encode(sound).decode()}}]}]}
    if tidy:
        body["systemInstruction"] = {"parts": [{"text": PROMPT}]}
        body["generationConfig"] = {"temperature": 0, "thinkingConfig": {"thinkingLevel": "low"},
                                    "responseMimeType": "application/json", "responseSchema": ANSWER}
    request = urllib.request.Request(URL.format(model), json.dumps(body).encode(),
                                     {"Content-Type": "application/json", "x-goog-api-key": secret})
    with urllib.request.urlopen(request, timeout=SECONDS) as r:
        answer = json.load(r)
    parts = (answer.get("candidates") or [{}])[0].get("content", {}).get("parts", [])
    text = "".join(p.get("text", "") for p in parts if not p.get("thought"))
    if tidy and text:
        said = json.loads(text)
        text = said["text"] if said["speech"] else ""
    return clean(text)


def write_down(sound):
    secret, problem = key(), ""
    if not secret:
        raise KeyProblem("Voice typing needs a Gemini key")
    if silent(sound):
        return ""
    for model, tidy in MODELS:
        try:
            return ask(model, tidy, sound, secret)
        except urllib.error.HTTPError as e:
            problem = problem_of(e)
            if e.code in (401, 403) or "API key" in problem:
                raise KeyProblem("Google does not accept the key")
            if e.code == 429:
                problem = "too many requests for now. Try again later."
        except (OSError, ValueError, KeyError, TypeError, http.client.HTTPException):
            problem = "no answer. Try again."
    raise VoiceError("Gemini: " + problem[:200])


async def live(sound, tell):
    """Takes the pieces of `sound` (16-bit, 16 kHz) as they come, calls tell() with the words so far, and returns the tidy text."""
    secret = key()
    if not secret:
        raise KeyProblem("Voice typing needs a Gemini key")
    pieces, news = [], asyncio.Condition()      # kept, so that the second model gets all of it too

    async def collect():
        async for piece in sound:
            async with news:
                pieces.append(piece)
                news.notify_all()
        async with news:
            pieces.append(None)
            news.notify_all()

    async def said():
        for model in LIVE_MODELS:
            try:
                return await live_text(model, secret, pieces, news, tell)
            except (WebSocketException, OSError, ValueError, asyncio.TimeoutError) as e:
                problem = str(e)[:200] or "no answer"
        raise VoiceError("Gemini: " + problem)
    collecting, saying = asyncio.create_task(collect()), asyncio.create_task(said())
    try:
        await asyncio.wait({collecting, saying}, return_when=asyncio.FIRST_COMPLETED)
        if not saying.done():
            collecting.result()         # raises when the page is gone
        return await saying
    finally:
        collecting.cancel()
        saying.cancel()
        await asyncio.gather(collecting, saying, return_exceptions=True)


async def live_text(model, secret, pieces, news, tell):
    async with connect(LIVE, additional_headers={"x-goog-api-key": secret}, open_timeout=10, close_timeout=1) as ws:
        async def send():
            async def say(value):
                await ws.send(json.dumps({"realtimeInput": value}))
            await say({"activityStart": {}})
            at = 0
            while True:
                async with news:
                    await news.wait_for(lambda: at < len(pieces))
                piece = pieces[at]
                at += 1
                if piece is None:
                    return await say({"activityEnd": {}})
                await say({"audio": {"mimeType": "audio/pcm;rate=16000", "data": base64.b64encode(piece).decode()}})

        async def read():
            text = ""
            async for message in ws:
                m = json.loads(message)
                content = m.get("serverContent") or {}
                if "interimInputTranscription" in content:
                    await tell(clean(content["interimInputTranscription"].get("text", "")))
                if "inputTranscription" in content:         # all of it so far, not only the news
                    text = clean(content["inputTranscription"].get("text", ""))
                if (m.get("voiceActivity") or {}).get("type") == "ACTIVITY_END":
                    return text
            raise OSError("the connection ended")

        await ws.send(json.dumps({"setup": {
            "model": "models/" + model, "generationConfig": {"responseModalities": ["TEXT"]},
            "inputAudioTranscription": {"mode": "SMART", "languageCodes": LANGUAGES, "customVocabulary": WORDS},
            # Our own end, not a pause: so a correction after a pause still counts.
            "realtimeInputConfig": {"automaticActivityDetection": {"disabled": True}}}}))
        if "setupComplete" not in json.loads(await asyncio.wait_for(ws.recv(), 10)):
            raise OSError("it did not start")
        sending, reading = asyncio.create_task(send()), asyncio.create_task(read())
        try:
            await asyncio.wait({sending, reading}, return_when=asyncio.FIRST_COMPLETED)
            return await asyncio.wait_for(reading, END_SECONDS)
        finally:
            sending.cancel()
            reading.cancel()
            await asyncio.gather(sending, reading, return_exceptions=True)
