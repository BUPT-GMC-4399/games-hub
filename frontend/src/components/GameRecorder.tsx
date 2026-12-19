import { useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { Mic } from 'lucide-react';
import { reserveMic } from './microphone';

const types = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/ogg;codecs=opus', 'audio/webm'];
const limit = 4 * 1024 * 1024;
const maxSeconds = 89; // Leave room for the last encoder frame.
const sessionSeconds = 145;
const reviewSeconds = 10;
const action = 'cursor-pointer rounded-lg bg-violet-600 px-4 py-2 font-semibold text-white hover:bg-violet-500';
type Stage = 'consent' | 'pending' | 'recording' | 'stopping' | 'review';
type Request = {
  port: MessagePort;
  expires: number;
  deadline: number;
  interval: number;
  cutoff?: number;
  mic?: ReturnType<typeof reserveMic>;
  startedAt?: number;
  duration?: number;
  recorder?: MediaRecorder;
  clip?: Blob;
  preview?: string;
};

export function supportsRecording() {
  try {
    return window.top === window && window.isSecureContext && !!navigator.userActivation &&
      typeof navigator.mediaDevices?.getUserMedia === 'function' &&
      typeof HTMLDialogElement !== 'undefined' && typeof HTMLDialogElement.prototype.showModal === 'function' &&
      typeof MediaRecorder !== 'undefined' && typeof MediaRecorder.isTypeSupported === 'function' &&
      types.some(type => MediaRecorder.isTypeSupported(type));
  } catch {
    // Recording is optional. A broken codec probe cannot break multiplayer.
    return false;
  }
}

function releaseMic(job: Request) {
  clearTimeout(job.cutoff);
  const mic = job.recorder;
  job.recorder = undefined;
  if (mic) {
    mic.ondataavailable = mic.onstop = mic.onerror = null;
    if (mic.state !== 'inactive') mic.stop();
  }
  job.mic?.release();
  job.mic = null;
}

// Lives in the trusted player page. The iframe may request the UI or cancel,
// but cannot start capture, confirm sharing, or obtain a live track.
export function GameRecorder({ frame, title }: {
  frame: RefObject<HTMLIFrameElement | null>;
  title: string;
}) {
  const current = useRef<Request | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const bar = useRef<HTMLDivElement>(null);
  const [stage, setStage] = useState<Stage | null>(null);
  const [now, setNow] = useState(0);

  function finish(job: Request, result: { ok: true; blob: Blob } | { ok: false; error: string }) {
    if (current.current !== job) return;
    current.current = null;
    clearInterval(job.interval);
    clearTimeout(job.expires);
    releaseMic(job);
    if (job.preview) URL.revokeObjectURL(job.preview);
    job.port.onmessage = null;
    try { job.port.postMessage(result); }
    finally { job.port.close(); setStage(null); }
  }

  function cancel(error = '已取消录音') {
    if (current.current) finish(current.current, { ok: false, error });
  }

  useLayoutEffect(() => {
    const iframe = frame.current;
    if (!iframe || !supportsRecording()) return;
    let lastRequest = -Infinity;
    function receive(event: MessageEvent) {
      if (event.origin !== 'null' || !iframe?.contentWindow || event.source !== iframe.contentWindow ||
          event.data?.type !== 'games-hub:record-audio' || event.data.version !== 1 ||
          event.ports.length !== 1) return;
      const [port] = event.ports;
      function reject(error: string) {
        port.postMessage({ ok: false, error });
        port.close();
      }
      if (current.current) return reject('已有录音请求正在处理。');
      if (document.fullscreenElement || document.pointerLockElement) return reject('请退出原生全屏或鼠标锁定后再试。');
      if (document.hidden || document.activeElement !== iframe || document.querySelector('dialog[open]') ||
          !navigator.userActivation.isActive) return reject('请回到游戏，点击录音按钮重试。');
      if (performance.now() - lastRequest < 1000) return reject('请求过于频繁，请稍后重试。');
      lastRequest = performance.now();
      const job: Request = {
        port, deadline: lastRequest + sessionSeconds * 1000,
        expires: window.setTimeout(() => cancel('本次录音已超时'), sessionSeconds * 1000),
        interval: window.setInterval(() => setNow(performance.now()), 250),
      };
      current.current = job;
      setNow(lastRequest);
      port.onmessage = ({ data }) => {
        if (data?.type === 'cancel' && current.current === job) cancel();
      };
      setStage('consent');
      port.postMessage({ status: 'ready' });
    }
    const discard = () => cancel('页面已切换，录音已丢弃。');
    const visibility = () => { if (document.hidden) discard(); };
    const immersive = () => { if (document.fullscreenElement || document.pointerLockElement) discard(); };
    window.addEventListener('message', receive);
    window.addEventListener('pagehide', discard);
    document.addEventListener('visibilitychange', visibility);
    document.addEventListener('fullscreenchange', immersive);
    document.addEventListener('pointerlockchange', immersive);
    iframe.addEventListener('load', discard);
    return () => {
      window.removeEventListener('message', receive);
      window.removeEventListener('pagehide', discard);
      document.removeEventListener('visibilitychange', visibility);
      document.removeEventListener('fullscreenchange', immersive);
      document.removeEventListener('pointerlockchange', immersive);
      iframe.removeEventListener('load', discard);
      discard();
    };
  }, [frame]);

  useLayoutEffect(() => {
    if (dialog.current && !dialog.current.open) {
      dialog.current.showModal();
      dialog.current.querySelector<HTMLElement>('h2')?.focus();
    }
    bar.current?.scrollIntoView({ block: 'nearest' });
  }, [stage]);

  function stop(job: Request) {
    if (job !== current.current || job.recorder?.state !== 'recording') return;
    setStage('stopping');
    clearTimeout(job.cutoff);
    job.recorder.stop();
    job.mic?.release();
  }

  async function start(job: Request) {
    if (current.current !== job || job.mic || document.hidden) return;
    const lease = reserveMic();
    if (!lease) return cancel('请先在房间语音栏关麦，或等待上次授权完成。');
    job.mic = lease;
    if (job.preview) URL.revokeObjectURL(job.preview);
    job.preview = undefined;
    job.clip = undefined;
    setStage('pending');
    try {
      const stream = await lease.ready;
      if (!stream || current.current !== job) return;
      // A retake shares the original deadline. Keep time for review and consent.
      const duration = Math.min(maxSeconds, Math.floor((job.deadline - performance.now()) / 1000) - reviewSeconds);
      if (duration < 1) return cancel('本次录音剩余时间不足，请重新发起。');
      const mic = job.recorder = new MediaRecorder(stream, {
        mimeType: types.find(type => MediaRecorder.isTypeSupported(type)), audioBitsPerSecond: 64000,
      });
      const failed = () => { if (job.recorder === mic) cancel('录音中断，请检查麦克风。'); };
      stream.getAudioTracks().forEach(t => { t.onended = failed; });
      const chunks: Blob[] = [];
      let bytes = 0;
      mic.onerror = failed;
      mic.ondataavailable = ({ data }) => {
        if (job.recorder !== mic) return;
        bytes += data.size;
        if (bytes > limit) return cancel('录音超过 4 MB，请缩短后重试。');
        if (data.size) chunks.push(data);
      };
      mic.onstop = () => {
        if (job.recorder !== mic) return;
        releaseMic(job);
        if (!bytes) return cancel('没有录到声音，请重新录制。');
        job.clip = new Blob(chunks, { type: mic.mimeType || chunks[0].type });
        job.preview = URL.createObjectURL(job.clip);
        setStage('review');
      };
      mic.start(1000);
      job.startedAt = performance.now();
      job.duration = duration;
      job.cutoff = window.setTimeout(() => stop(job), duration * 1000);
      setStage('recording');
      job.port.postMessage({ status: 'recording' });
    } catch {
      if (current.current === job) cancel('无法录音，请检查网站麦克风权限和设备。');
    }
  }

  const job = current.current;
  if (!job || !stage) return null;
  const remaining = Math.max(0, Math.ceil((job.deadline - now) / 1000));
  const discard = <button type="button" data-recorder="cancel" onClick={() => cancel()}
    className="cursor-pointer rounded-lg border border-white/20 px-3 py-2 text-slate-100">取消</button>;
  if (stage === 'recording' || stage === 'stopping') {
    return <div ref={bar} className="flex shrink-0 flex-wrap items-center gap-2 bg-[#201326] px-3 py-2 text-sm text-white">
      <Mic className="size-4 text-rose-400" aria-hidden />
      <span className="mr-auto font-mono">录音中 · {Math.max(0, Math.floor((now - job.startedAt!) / 1000))} / {job.duration} 秒</span>
      <button type="button" data-recorder="stop" className={action} disabled={stage === 'stopping'}
        onClick={() => stop(job)}>停止录音</button>{discard}
    </div>;
  }
  return <dialog ref={dialog} aria-label="Games Hub 录音" onCancel={event => { event.preventDefault(); cancel(); }}
    className="fixed inset-0 m-auto w-[min(26rem,94vw)] rounded-2xl border border-violet-300/30 bg-[#151428] p-5 text-sm text-slate-100 backdrop:bg-black/60">
    <h2 tabIndex={-1} className="font-semibold text-violet-200">Games Hub · 麦克风录音</h2>
    <p className="my-3 break-words">《<bdi>{title}</bdi>》请求一段录音。每次最多 {maxSeconds} 秒，切换标签页会取消。
      只有点击「交给作品」后，游戏才能获取并分享这段声音。</p>
    <p className="mb-3 text-xs text-slate-300">本次请求还剩 {remaining} 秒，含授权、录音、重录和试听。</p>
    {stage === 'review' && <audio className="mb-3 w-full" src={job.preview} controls />}
    <div className="flex flex-wrap items-center gap-2">
      {stage === 'pending' ? <span role="status">正在等待麦克风授权…</span> :
        <button type="button" data-recorder="start" className={action} disabled={remaining <= reviewSeconds + 1} onClick={() => void start(job)}>
          {stage === 'review' ? '重新录制' : '允许并开始录音'}</button>}
      {stage === 'review' && <button type="button" data-recorder="share" className={action}
        onClick={() => { if (job.clip) finish(job, { ok: true, blob: job.clip }); }}>交给作品</button>}
      {discard}
    </div>
  </dialog>;
}
