import { useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { Headphones, Mic, MicOff, PhoneOff } from 'lucide-react';
import { reserveMic } from './microphone';
import {
  MAX_SPATIAL_PEERS,
  SpatialVoiceMixer,
  parseSpatialConfig,
  type SpatialConfig,
} from './spatialVoice';
import processorUrl from './voice-processor.js?url&no-inline';

type Frame = RefObject<HTMLIFrameElement | null>;
type Room = { code: string; player_id: string; session: string; socket: WebSocket };
const PLAYER_ID_BYTES = 36;
const FRAME_BYTES = 640; // 20 ms of 16 kHz mono PCM

export function RoomVoice({ ticket, frame }: { ticket: string; frame: Frame }) {
  const [room, setRoom] = useState<Room | null>(null);
  const [disconnected, setDisconnected] = useState(false);

  useLayoutEffect(() => {
    const url = new URL('/multiplayer/voice', window.location.href);
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    const socket = new WebSocket(url);
    socket.binaryType = 'arraybuffer';
    socket.onopen = () => socket.send(JSON.stringify({ type: 'connect', ticket }));
    socket.onmessage = ({ data }) => {
      if (typeof data !== 'string') return;
      const event = JSON.parse(data);
      if (event.type === 'room') setRoom({ ...event, socket });
      if (event.type === 'left') setRoom(null);
    };
    socket.onclose = (event) => {
      setRoom(null);
      if (event.code !== 1000) setDisconnected(true);
    };
    const close = () => socket.close();
    window.addEventListener('pagehide', close);
    return () => {
      window.removeEventListener('pagehide', close);
      socket.onclose = socket.onmessage = socket.onopen = null;
      close();
    };
  }, [ticket]);

  if (disconnected) {
    return <p role="status" className="shrink-0 bg-[#151428] px-3 py-2 text-xs text-amber-200">
      语音已断开，重新连接游戏后可再次加入语音。
    </p>;
  }
  return room && <VoiceControls key={room.session} room={room} frame={frame} />;
}

const decoder = new TextDecoder();
const button = 'inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border px-3 font-semibold transition disabled:opacity-60';

function VoiceControls({ room, frame }: { room: Room; frame: Frame }) {
  const { socket, code, session, player_id } = room;
  const [joining, setJoining] = useState(false);
  const [listeners, setListeners] = useState(0);
  const joined = listeners > 0;
  const [mic, setMic] = useState<'off' | 'pending' | 'on'>('off');
  const [allowed, setAllowed] = useState(true);
  const [error, setError] = useState('');
  const audio = useRef<AudioContext | null>(null);
  const node = useRef<AudioWorkletNode | null>(null);
  const mixer = useRef<SpatialVoiceMixer | null>(null);
  const source = useRef<MediaStreamAudioSourceNode | null>(null);
  const micLease = useRef<ReturnType<typeof reserveMic>>(null);
  const gate = useRef(true);
  const volumes = useRef(new Map<string, number>());
  const spatial = useRef<SpatialConfig | null>(null);

  function mute() {
    source.current?.disconnect();
    source.current = null;
    micLease.current?.release();
    micLease.current = null;
    node.current?.port.postMessage({ type: 'gate', enabled: false });
    setMic('off');
  }

  function leave() {
    mute();
    mixer.current?.close();
    mixer.current = null;
    if (node.current) {
      node.current.port.close();
      node.current.disconnect();
      node.current = null;
      if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: 'leave' }));
    }
    void audio.current?.close();
    audio.current = null;
    setJoining(false);
    setListeners(0);
    setError('');
  }

  useLayoutEffect(() => {
    function receive({ data }: MessageEvent) {
      if (!node.current) return;
      if (typeof data === 'string') {
        const event = JSON.parse(data);
        if (event.type === 'listeners') {
          setListeners(event.count);
          setJoining(false);
        }
        return;
      }
      if (!(data instanceof ArrayBuffer) || data.byteLength !== PLAYER_ID_BYTES + FRAME_BYTES) return;
      const id = decoder.decode(new Uint8Array(data, 0, PLAYER_ID_BYTES));
      const slot = mixer.current?.ensurePeer(id) ?? 0;
      const gain = mixer.current ? 1 : (volumes.current.get(id) ?? 1);
      node.current.port.postMessage({ id, slot, gain, pcm: new Int16Array(data, PLAYER_ID_BYTES) }, [data]);
    }

    // Games can restrict an already enabled mic, never acquire one.
    function control(event: MessageEvent) {
      const data = event.data;
      if (event.origin !== 'null' || event.source !== frame.current?.contentWindow ||
          data?.type !== 'games-hub:voice' || data.code !== code || data.player_id !== player_id) return;
      if (typeof data.transmit === 'boolean' && data.transmit !== gate.current) {
        gate.current = data.transmit;
        setAllowed(data.transmit);
        node.current?.port.postMessage({ type: 'gate', enabled: data.transmit && !!source.current });
      }
      if (data.volumes && typeof data.volumes === 'object') {
        volumes.current.clear();
        for (const [id, value] of Object.entries(data.volumes).slice(0, MAX_SPATIAL_PEERS)) {
          if (typeof value === 'number' && Number.isFinite(value)) {
            volumes.current.set(id, Math.max(0, Math.min(1, value)));
          }
        }
        mixer.current?.setVolumes(volumes.current);
      }
      if ('spatial' in data) {
        const parsed = parseSpatialConfig(data.spatial, player_id);
        if (parsed) {
          spatial.current = parsed.enabled
            ? {
                ...parsed,
                listener: parsed.listener ?? spatial.current?.listener,
                peers: parsed.peers ?? spatial.current?.peers,
              }
            : null;
          mixer.current?.setSpatial(spatial.current);
        }
      }
    }

    socket.addEventListener('message', receive);
    window.addEventListener('message', control);
    window.addEventListener('pagehide', leave);
    return () => {
      socket.removeEventListener('message', receive);
      window.removeEventListener('message', control);
      window.removeEventListener('pagehide', leave);
      leave();
    };
  }, [room, frame]);

  useLayoutEffect(() => {
    frame.current?.contentWindow?.postMessage({
      type: 'games-hub:voice-state', code, player_id, joined,
      mic: mic === 'on', transmitting: mic === 'on' && allowed, spatial: true,
    }, '*');
  }, [frame, code, player_id, joined, mic, allowed]);

  async function join() {
    setError('');
    if (!window.isSecureContext || !window.AudioContext || !window.AudioWorkletNode) {
      setError('请使用支持语音的浏览器，通过 HTTPS 或 localhost 打开游戏。');
      return;
    }
    setJoining(true);
    try {
      // Firefox requires the default device rate for MediaStream input.
      const context = new AudioContext({ latencyHint: 'interactive' });
      audio.current = context;
      await Promise.all([context.resume(), context.audioWorklet.addModule(processorUrl)]);
      if (audio.current !== context) return;
      const processor = new AudioWorkletNode(context, 'room-voice', {
        channelCount: 1,
        channelCountMode: 'explicit',
        numberOfInputs: 1,
        numberOfOutputs: MAX_SPATIAL_PEERS,
        outputChannelCount: Array(MAX_SPATIAL_PEERS).fill(1),
      });
      node.current = processor;
      const spatialMixer = new SpatialVoiceMixer(context, processor, MAX_SPATIAL_PEERS);
      spatialMixer.setVolumes(volumes.current);
      spatialMixer.setSpatial(spatial.current);
      mixer.current = spatialMixer;
      processor.onprocessorerror = () => {
        if (node.current !== processor) return;
        leave();
        setError('音频处理已中断，请重新加入语音。');
      };
      processor.port.onmessage = ({ data }) => {
        // Drop delayed speech rather than building up a backlog on a slow link.
        if (node.current === processor && source.current && gate.current &&
            socket.readyState === WebSocket.OPEN && socket.bufferedAmount < FRAME_BYTES * 5 &&
            context.currentTime - data.time < 0.12) {
          socket.send(data.pcm);
        }
      };
      socket.send(JSON.stringify({ type: 'join', session }));
    } catch {
      leave();
      setError('无法启动音频，请检查浏览器后重试。');
    }
  }

  async function unmute() {
    const processor = node.current;
    if (!processor) return;
    const lease = reserveMic();
    if (!lease) {
      setError('麦克风正在使用或等待授权，请稍后再开麦。');
      return;
    }
    micLease.current = lease;
    setMic('pending');
    setError('');
    try {
      const [stream] = await Promise.all([lease.ready, audio.current!.resume()]);
      if (!stream || node.current !== processor || micLease.current !== lease) return;
      const input = audio.current!.createMediaStreamSource(stream);
      input.connect(processor);
      source.current = input;
      stream.getAudioTracks()[0].onended = () => {
        if (source.current === input) {
          mute();
          setError('麦克风已断开，请检查设备后重新开麦。');
        }
      };
      processor.port.postMessage({ type: 'gate', enabled: gate.current });
      setMic('on');
    } catch (err) {
      if (node.current !== processor || micLease.current !== lease) return;
      mute();
      setError(err instanceof DOMException && err.name === 'NotAllowedError'
        ? '麦克风未授权，请在网站权限中允许使用麦克风。'
        : '麦克风不可用，请检查设备或浏览器设置。');
    }
  }

  return (
    <div className="flex shrink-0 flex-wrap items-center gap-2 border-t border-violet-300/15 bg-[#151428] px-3 py-2 text-xs text-slate-200">
      <Headphones className="h-4 w-4 text-violet-300" aria-hidden />
      <span className="mr-auto" role="status">
        房间语音 <span className="font-mono text-slate-400">{code}</span>
        {joined && ` · ${listeners} 人 · ${mic !== 'on' ? '仅收听' : allowed ? '正在开麦' : '已开麦，游戏暂停发言'}`}
      </span>
      {joined ? (
        <>
          <button type="button" disabled={mic === 'pending'} onClick={mic === 'on' ? mute : unmute}
            className={`${button} ${mic === 'on' ? 'border-emerald-400/40 bg-emerald-500/15 text-emerald-200' : 'border-violet-400/40 bg-violet-500/15 hover:bg-violet-500/25'}`}>
            {mic === 'on' ? <Mic className="h-4 w-4" aria-hidden /> : <MicOff className="h-4 w-4" aria-hidden />}
            {mic === 'pending' ? '等待授权' : mic === 'on' ? '关麦' : '开麦'}
          </button>
          <button type="button" onClick={leave} className={`${button} border-rose-400/25 text-rose-200 hover:bg-rose-500/15`}>
            <PhoneOff className="h-4 w-4" aria-hidden /> 退出语音
          </button>
        </>
      ) : (
        <button type="button" disabled={joining} onClick={join}
          className={`${button} border-violet-400/35 bg-violet-600 text-white hover:bg-violet-500`}>
          {joining ? '正在加入…' : '加入语音'}
        </button>
      )}
      {error && <span role="alert" className="w-full text-rose-200">{error}</span>}
    </div>
  );
}
