// Turns microphone audio into 16 kHz, 16-bit PCM frames of 100 ms (3200 bytes) for speech-to-text.
class Pcm16Writer extends AudioWorkletProcessor {
  constructor() {
    super();
    this.ratio = sampleRate / 16000;
    this.pos = 0;
    this.frame = new Int16Array(1600);
    this.n = 0;
  }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (!ch) return true;
    // Average the input samples that fall into each 16 kHz output sample (a cheap low-pass).
    while (this.pos < ch.length) {
      const start = Math.floor(this.pos);
      const end = Math.min(ch.length, Math.floor(this.pos + this.ratio));
      let sum = 0;
      let count = 0;
      for (let i = start; i < Math.max(end, start + 1) && i < ch.length; i++) {
        sum += ch[i];
        count++;
      }
      const v = Math.max(-1, Math.min(1, count ? sum / count : 0));
      this.frame[this.n++] = v < 0 ? v * 0x8000 : v * 0x7fff;
      if (this.n === this.frame.length) {
        this.port.postMessage(this.frame.buffer, [this.frame.buffer]);
        this.frame = new Int16Array(1600);
        this.n = 0;
      }
      this.pos += this.ratio;
    }
    this.pos -= ch.length;
    return true;
  }
}
registerProcessor('pcm16-writer', Pcm16Writer);
