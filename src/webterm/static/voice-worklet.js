/* Runs next to the microphone: 16-bit sound with 16000 samples a second, in pieces of a tenth of a second. */
registerProcessor("voice", class extends AudioWorkletProcessor {
  constructor() {
    super();
    this.piece = []; this.sum = this.n = this.at = 0;
    this.port.onmessage = () => { this.send(); this.port.postMessage(null); };       // the end
  }
  send() { if (this.piece.length) this.port.postMessage(Int16Array.from(this.piece, s => Math.max(-1, Math.min(1, s)) * 32767)); this.piece = []; }
  process([[samples]]) {
    for (const s of samples || []) {
      this.sum += s; this.n++; this.at += 16000 / sampleRate;
      if (this.at < 1) continue;
      this.piece.push(this.sum / this.n); this.at -= 1; this.sum = this.n = 0;
      if (this.piece.length === 1600) this.send();
    }
    return true;
  }
});
