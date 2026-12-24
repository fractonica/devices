// The microphone's samples, out of the browser's audio thread (packages/device-page/src/mic.ts): in pieces of a few
// milliseconds, since every message has its price. Plain JavaScript in a file of its own: that thread loads nothing else.
class Mic extends AudioWorkletProcessor {
  constructor() {
    super();
    this.piece = new Float32Array(1024);
    this.at = 0;
  }
  process(inputs) {
    const heard = inputs[0]?.[0];
    if (heard) {
      for (let i = 0; i < heard.length; i++) {
        this.piece[this.at++] = heard[i];
        if (this.at === this.piece.length) {
          this.port.postMessage(this.piece, [this.piece.buffer]);
          this.piece = new Float32Array(1024);
          this.at = 0;
        }
      }
    }
    return true;
  }
}
registerProcessor('fractonica-mic', Mic);
