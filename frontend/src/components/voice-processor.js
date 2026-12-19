// Device-rate Web Audio, 16 kHz mono on the wire. Keep fractional positions
// in integer ticks so 44.1 kHz and render block boundaries don't cause drift.
const WIRE_RATE = 16000;
const FRAME = 320; // 20 ms
const MAX_FRAMES = 6; // At most 120 ms queued per speaker.
const RELEASE = 1 / (sampleRate * 0.1); // Recover full gain over 100 ms.

class RoomVoiceProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.capture = new Int16Array(FRAME);
    this.used = 0;
    this.maxPeers = options?.processorOptions?.maxPeers ?? 7;
    this.mixGain = 1;
    this.peers = new Map();
    this.port.onmessage = ({ data }) => {
      if (data.type === 'gate' || data.type === 'flush') {
        if (data.type === 'gate') this.enabled = data.enabled;
        else {
          this.peers.clear();
          this.mixGain = 1;
        }
        this.used = 0;
        this.ticks = 0;
        this.sum = 0;
        return;
      }
      const { id, pcm, gain, time = currentTime } = data;
      if (currentTime - time >= MAX_FRAMES * FRAME / WIRE_RATE) return;
      if (gain === 0) {
        this.peers.delete(id);
        return;
      }
      let peer = this.peers.get(id);
      if (!peer) {
        // A replacement may start before the previous player's queue drains.
        if (this.peers.size === this.maxPeers) {
          let oldest;
          for (const item of this.peers.values()) {
            if (!oldest || item.last < oldest.last) oldest = item;
          }
          this.peers.delete(oldest.id);
        }
        // Give each speaker a small independent jitter buffer.
        peer = { id, queue: [], offset: 0, start: currentFrame + sampleRate * 0.04 };
        this.peers.set(id, peer);
      }
      peer.last = currentFrame;
      if (peer.queue.length >= MAX_FRAMES) {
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

    const output = outputs[0][0];
    for (const [id, peer] of this.peers) {
      if (currentFrame < peer.start) continue;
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
    // Fast peak limiter. Keep quiet voices at their original level and
    // preserve the relative volume of overlapping speakers during peaks.
    for (let i = 0; i < output.length; i++) {
      this.mixGain = Math.min(1, this.mixGain + RELEASE);
      const level = Math.abs(output[i]);
      if (level * this.mixGain > 1) this.mixGain = 1 / level;
      output[i] *= this.mixGain;
    }
    return true;
  }
}

registerProcessor('room-voice', RoomVoiceProcessor);
