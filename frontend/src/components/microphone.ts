// Both features capture the same local input. Never share a track or allow
// real-time voice to transmit an unconfirmed take. A permission prompt may
// outlive its UI, so keep the lease until the browser settles the request.
let busy = false;

export function reserveMic() {
  if (busy) return null;
  busy = true;
  let released = false;
  let stream: MediaStream | undefined;
  function close() {
    stream?.getTracks().forEach(track => { track.onended = null; track.stop(); });
    busy = false;
  }
  async function open() {
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true }, video: false,
      });
      if (!released) return stream;
      close();
      return null;
    } catch (error) {
      busy = false;
      throw error;
    }
  }
  return {
    ready: open(),
    release() {
      if (released) return;
      released = true;
      if (stream) close();
    },
  };
}
