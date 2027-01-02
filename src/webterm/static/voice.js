/* Voice typing: the sound goes to the server while you speak, the words appear at once in a small box,
   and at the end the tidy text is typed. When the live way fails, the whole recording is sent instead. */
const VOICE_RATE = 16000, VOICE_MAX = 300;      // samples and seconds
let voiceOn = false;   // is there a key?
let voice = null;      // { state: "asking" | "on" | "writing", tab, inNotes, pieces, … }

function wavOf(pieces) {
  const size = pieces.reduce((n, p) => n + p.length * 2, 0), out = new DataView(new ArrayBuffer(44 + size));
  const word = (at, s) => [...s].forEach((c, i) => out.setUint8(at + i, c.charCodeAt(0)));
  word(0, "RIFF"); out.setUint32(4, 36 + size, true); word(8, "WAVEfmt ");
  out.setUint32(16, 16, true); out.setUint16(20, 1, true); out.setUint16(22, 1, true);
  out.setUint32(24, VOICE_RATE, true); out.setUint32(28, VOICE_RATE * 2, true); out.setUint16(32, 2, true); out.setUint16(34, 16, true);
  word(36, "data"); out.setUint32(40, size, true);
  let at = 44;
  for (const p of pieces) for (const s of p) { out.setInt16(at, s, true); at += 2; }
  return out.buffer;
}
/* Hears when the speaker is done: 2 seconds without a voice and without new words. */
class Ear {
  constructor(now) { this.last = []; this.top = 0; this.voiceAt = this.wordsAt = now; this.words = ""; }
  hear(piece, now) {
    let sum = 0;
    for (const s of piece) sum += s * s;
    const loud = Math.sqrt(sum / (piece.length || 1));
    this.last.push(loud); if (this.last.length > 50) this.last.shift();
    this.top = Math.max(this.top, loud);
    // Louder than the noise of the room, and not only a far-away voice.
    if (loud > Math.max(20, 3 * Math.min(...this.last), this.top / 10)) this.voiceAt = now;
  }
  read(words, now) { if (words !== this.words) { this.words = words; this.wordsAt = now; } }
  rest(now) { this.voiceAt = this.wordsAt = now; }
  done(now) {
    const quiet = now - this.voiceAt, still = now - this.wordsAt;
    // Without new words for long, the noise is not the speaker. Before the first word there is time to think.
    return this.words ? quiet >= 2000 && still >= 1500 || still >= 6000 : quiet >= 3000 && still >= 10000;
  }
}
if (typeof module === "object") module.exports = { wavOf, Ear };

function drawVoice() {
  const on = voice?.state === "on", s = on ? Math.floor((performance.now() - voice.since) / 1000) : 0;
  for (const b of document.querySelectorAll("[data-voice]")) {
    b.setAttribute("aria-pressed", on); b.classList.toggle("writing", !!voice && !on);
    const time = b.querySelector(".time");
    if (time) time.textContent = on ? `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}` : "";
  }
  drawWords();
  if (on && s >= VOICE_MAX) endVoice();
}
/* The words so far, next to the cursor of the tab they are for. */
function drawWords() {
  const box = $("said"), v = voice, tab = v?.tab;
  box.hidden = !v || !v.inNotes && !tab.shown;
  if (box.hidden) return;
  const text = v.words || { asking: "Starting the microphone…", on: v.held ? "Listening… let go to type" : "Listening…", writing: "…" }[v.state], p = box.firstElementChild;
  p.textContent = text; p.dir = isRtl(text) ? "rtl" : "ltr";
  box.classList.toggle("waiting", !v.words || v.state === "writing");
  const { x, y, w, h } = v.inNotes ? WHOLE : tab.place, { clientWidth: W, clientHeight: H } = $("screens"), s = box.style;
  const row = v.inNotes ? H : y * H + 6 + tab.term.buffer.active.cursorY * cell.h, above = row > (y + h / 2) * H;
  s.left = x * W + 12 + "px"; s.width = w * W - 24 + "px";
  s.bottom = above ? H - row + 10 + "px" : ""; s.top = above ? "" : row + cell.h + 10 + "px";
}

/* A click starts, and a pause or another click ends it. Holding the button is a walkie-talkie: it ends when you let go. */
const HOLD = 400;
/* Ready before the press, and kept: only the microphone itself still has to start. */
let ears = null;
function readyEars() {
  if (ears && ears.context.state !== "closed") return ears;
  const context = new AudioContext();
  ears = { context, module: context.audioWorklet.addModule("/static/voice-worklet.js") };
  ears.module.catch(() => { ears = null; });
  return ears;
}
function voiceButton(b) {
  let held = null;
  b.addEventListener("pointerenter", e => { if (e.pointerType === "mouse" && !voice && window.AudioWorkletNode) readyEars(); });
  b.addEventListener("pointerdown", e => {
    if (e.button || held || !voiceOn) return;
    const before = voice;
    toggleVoice();
    if (before || !voice) return;
    held = voice; held.held = true; held.downAt = performance.now(); drawVoice();
    b.setPointerCapture(e.pointerId);
  });
  const up = e => {
    const v = held;
    held = null;
    if (!v || voice !== v) return;
    v.held = false;
    ears?.context.resume().catch(() => {});        // a touch counts for the browser only when it ends
    v.ear?.rest(performance.now());
    // Not before the microphone runs: the question of the browser may have taken the pointer away.
    if (e.type === "pointerup" && v.state === "on" && performance.now() - v.downAt >= HOLD) endVoice();
    else drawVoice();
  };
  b.addEventListener("pointerup", up); b.addEventListener("pointercancel", up); b.addEventListener("lostpointercapture", up);
  b.addEventListener("contextmenu", e => e.preventDefault());
  b.addEventListener("click", e => { if (!e.detail || !voiceOn) toggleVoice(); });      // from the keyboard, or to ask for the key
}

/* The first press starts. A pause or the second press types. Esc throws the recording away. */
async function toggleVoice() {
  if (voice) return voice.state === "on" && endVoice();
  if (!navigator.mediaDevices?.getUserMedia) return toast("Browsers allow the microphone only over HTTPS or on localhost");
  if (!voiceOn) return askKey();
  const inNotes = noting || $("notes").contains(document.activeElement), tab = active;
  if (!inNotes && !tab) return;
  const mine = voice = { state: "asking", inNotes, tab, pieces: [], words: "" };
  drawVoice();
  try {
    const { context, module } = readyEars();
    context.resume().catch(() => {});       // before any waiting: Safari wants it in the click
    // Without echo cancellation: on a Mac it makes the microphone start late.
    mine.stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: false, noiseSuppression: true, autoGainControl: true } });
    await module; context.resume().catch(() => {});
    if (voice !== mine) return stopSound(mine);
    mine.answer = listenLive(mine);
    mine.node = new AudioWorkletNode(context, "voice", { numberOfOutputs: 0, channelCount: 1, channelCountMode: "explicit" });
    mine.node.port.onmessage = ({ data }) => {
      if (!data) return writeVoice(mine);
      if (voice !== mine) return;
      if (mine.state === "asking") {        // a microphone takes a moment to start: only now nothing is lost
        clearTimeout(mine.wait);
        mine.state = "on"; mine.since = performance.now(); mine.ear = new Ear(mine.since); mine.timer = setInterval(drawVoice, 500); drawVoice();
      }
      mine.pieces.push(data);
      mine.ear.hear(data, performance.now());
      if (mine.ws.readyState === 1) mine.sendNew();
      if (mine.state === "on" && !mine.held && mine.ear.done(performance.now())) endVoice();
    };
    mine.source = context.createMediaStreamSource(mine.stream);
    mine.source.connect(mine.node);
    mine.stream.getTracks()[0].onended = () => { if (voice === mine && mine.state === "on") endVoice(); };       // unplugged
    mine.wait = setTimeout(() => { if (voice === mine) { dropVoice(mine); ears = null; toast("No sound comes from the microphone"); } }, 8000);
  } catch (e) {
    dropVoice(mine);
    toast(e.name === "NotAllowedError" ? "Allow this page to use the microphone" : e.name === "NotFoundError" ? "No microphone found" : e.message);
  }
}
function askKey(problem = "") {
  $("voice-error").textContent = problem; $("voice-secret").value = "";
  if (!$("voice-key").open) $("voice-key").showModal();
  $("voice-secret").focus();
}
function keyForm() {
  $("voice-cancel").onclick = () => $("voice-key").close();
  $("voice-key").onclose = () => active?.term.focus();
  $("voice-key").firstElementChild.onsubmit = async e => {
    e.preventDefault();
    $("voice-error").textContent = ""; $("voice-save").disabled = true;
    try {
      await api("/api/voice/key", { key: $("voice-secret").value });
      voiceOn = true; $("voice-secret").value = ""; $("voice-key").close();
      toast("Ready. Press the microphone and speak, or the button next to it to correct a message.");
    } catch (err) { $("voice-error").textContent = err.message; }
    $("voice-save").disabled = false;
  };
}
/* Gives the tidy text, or null when it did not work. */
function listenLive(v) {
  const ws = v.ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws/voice`);
  let sent = 0;
  v.sendNew = () => { while (sent < v.pieces.length) ws.send(v.pieces[sent++]); if (v.ended) ws.send("end"); };
  return new Promise(done => {
    ws.onopen = v.sendNew;
    ws.onclose = () => done(null);
    ws.onmessage = e => {
      const m = JSON.parse(e.data);
      if (m.t === "words") { v.words = m.text; v.ear.read(m.text, performance.now()); if (voice === v) drawWords(); }
      else done(m.t === "done" && (m.text || !v.words) ? m.text : null);
    };
  });
}
async function wholeVoice(v) {
  const r = await fetch("/api/voice", { method: "POST", headers: { "Content-Type": "application/octet-stream" }, body: wavOf(v.pieces) });
  const data = await r.json().catch(() => ({}));
  if (r.status === 401) showLogin();
  if (data.key) { voiceOn = false; askKey(data.error); }
  if (!r.ok) throw new Error(data.error || "Voice typing failed");
  return data.text;
}
function endVoice() { voice.state = "writing"; clearInterval(voice.timer); drawVoice(); voice.node.port.postMessage("end"); }
function stopSound(v) {
  clearInterval(v.timer); clearTimeout(v.wait); v.stream?.getTracks().forEach(t => t.stop());
  v.source?.disconnect();
  if (voice === v || !voice) ears?.context.suspend().catch(() => {});
}
function dropVoice(v = voice) {
  if (!v) return;
  stopSound(v); v.ws?.close();
  if (voice === v) voice = null;
  drawVoice();
}
async function writeVoice(v) {
  stopSound(v);
  if (voice !== v) return;      // thrown away
  v.ended = true;
  if (v.ws.readyState === 1) v.sendNew();
  try {
    const late = new Promise(done => setTimeout(done, 12000, null));
    const text = await Promise.race([v.answer, late]) ?? (voice === v ? await wholeVoice(v) : "");
    if (voice !== v) return;
    if (!text) return toast("Nothing was heard");
    if (v.inNotes) return notes.editor.replace(text + " ");
    await connected(v.tab);
    v.tab.term.paste(text + " ");
    if (v.tab === active && !noting) v.tab.term.focus();
  } catch (e) { toast(e.message); } finally { dropVoice(v); }
}
