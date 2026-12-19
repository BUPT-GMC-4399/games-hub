// Device-rate Web Audio, 16 kHz mono on the wire. Keep fractional positions
// in integer ticks so 44.1 kHz and render block boundaries don't cause drift.
const WIRE_RATE = 16000;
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
        this.ticks = 0;
        this.sum = 0;
        return;
      }
      const { id, pcm, gain = 1, slot = 0 } = data;
      let peer = this.peers.get(id);
      if (!peer) {
        // Give each speaker a small independent jitter buffer.
        peer = { queue: [], offset: 0, start: currentFrame + sampleRate * 0.04, slot: 0 };
        this.peers.set(id, peer);
      }
      if (peer.queue.length >= 6) {
        peer.queue.shift();
        peer.offset = 0;
      }
      peer.queue.push(pcm);
      peer.gain = typeof gain === 'number' ? gain : 1;
      peer.slot = Number.isInteger(slot) && slot >= 0 ? slot : 0;
    };
  }

  process(inputs, outputs) {
    const mic = inputs[0][0];
    if (mic && this.enabled) {
      for (let i = 0; i < mic.length; i++) {
        // Average the part of each input sample inside this wire sample.
        let remaining = WIRE_RATE;
        while (remaining > 0) {
          const weight = Math.min(remaining, sampleRate - this.ticks);
          this.sum += mic[i] * weight;
          this.ticks += weight;
          remaining -= weight;
          if (this.ticks < sampleRate) break;
          this.capture[this.used++] = Math.round(Math.max(-1, Math.min(1, this.sum / sampleRate)) * 32767);
          this.ticks = this.sum = 0;
          if (this.used === FRAME) {
            this.port.postMessage({ pcm: this.capture.buffer, time: currentTime });
            this.used = 0;
          }
        }
      }
    }

    for (const [id, peer] of this.peers) {
      if (currentFrame < peer.start) continue;
      const output = outputs[peer.slot < outputs.length ? peer.slot : 0]?.[0];
      if (!output) continue;
      for (let i = 0; i < output.length && peer.queue.length; i++) {
        const index = Math.floor(peer.offset / sampleRate);
        const a = peer.queue[0][index];
        const b = peer.queue[0][index + 1] ?? peer.queue[1]?.[0] ?? a;
        const fraction = (peer.offset % sampleRate) / sampleRate;
        output[i] += (a + (b - a) * fraction) * peer.gain / 32768;
        peer.offset += WIRE_RATE;
        if (peer.offset >= FRAME * sampleRate) {
          peer.queue.shift();
          peer.offset -= FRAME * sampleRate;
        }
      }
      if (!peer.queue.length) this.peers.delete(id);
    }
    return true;
  }
}

registerProcessor('room-voice', RoomVoiceProcessor);
