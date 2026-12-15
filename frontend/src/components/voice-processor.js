// Runs on the audio thread at 16 kHz. Only remote frames reach the speakers.
const FRAME = 320; // 20 ms

class RoomVoiceProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.capture = new Int16Array(FRAME);
    this.used = 0;
    this.peers = new Map();
    this.port.onmessage = ({ data }) => {
      if (data.type === 'gate') {
        this.enabled = data.enabled;
        this.used = 0;
        return;
      }
      const { id, pcm, gain } = data;
      let peer = this.peers.get(id);
      if (!peer) {
        // Give each speaker a small independent jitter buffer.
        peer = { queue: [], offset: 0, start: currentFrame + FRAME * 2 };
        this.peers.set(id, peer);
      }
      if (peer.queue.length >= 6) {
        peer.queue.shift();
        peer.offset = 0;
      }
      peer.queue.push(pcm);
      peer.gain = gain;
    };
  }

  process(inputs, outputs) {
    const mic = inputs[0][0];
    if (mic && this.enabled) {
      for (let i = 0; i < mic.length; i++) {
        this.capture[this.used++] = Math.round(Math.max(-1, Math.min(1, mic[i])) * 32767);
        if (this.used === FRAME) {
          this.port.postMessage({ pcm: this.capture.buffer, time: currentTime });
          this.used = 0;
        }
      }
    }

    const output = outputs[0][0];
    for (const [id, peer] of this.peers) {
      if (currentFrame < peer.start) continue;
      for (let i = 0; i < output.length && peer.queue.length; i++) {
        output[i] += peer.queue[0][peer.offset++] * peer.gain / 32768;
        if (peer.offset === FRAME) {
          peer.queue.shift();
          peer.offset = 0;
        }
      }
      if (!peer.queue.length) this.peers.delete(id);
    }
    return true;
  }
}

registerProcessor('room-voice', RoomVoiceProcessor);
