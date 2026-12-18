import { useEffect, useRef, useState, type RefObject } from 'react';
import { Bug, Camera, CheckCircle2, ImagePlus, Lightbulb, Send, Terminal, X } from 'lucide-react';
import { api, type FeedbackKind, type GameCardItem } from '../api';

interface PlayConsoleProps {
  game: GameCardItem;
  frame: RefObject<HTMLIFrameElement | null>;
  signedIn: boolean;
  onLogin: () => void;
  onClose: () => void;
}

async function resizeScreenshot(file: File) {
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type) || file.size > 16 * 1024 ** 2) {
    throw new Error('请选择 16 MiB 以内的 PNG、JPEG 或 WebP 图片。');
  }
  const image = await createImageBitmap(file);
  try {
    const scale = Math.min(1, 1600 / Math.max(image.width, image.height), Math.sqrt(1e6 / (image.width * image.height)));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.floor(image.width * scale));
    canvas.height = Math.max(1, Math.floor(image.height * scale));
    canvas.getContext('2d')!.drawImage(image, 0, 0, canvas.width, canvas.height);
    return await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error('无法转换截图。')), 'image/png');
    });
  } finally {
    image.close();
  }
}

export function PlayConsole({ game, frame, signedIn, onLogin, onClose }: PlayConsoleProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [kind, setKind] = useState<FeedbackKind>('suggestion');
  const [text, setText] = useState('');
  const [image, setImage] = useState<Blob>();
  const [preview, setPreview] = useState('');
  const [capturing, setCapturing] = useState(true);
  const [error, setError] = useState('');
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState(false);
  const imageRequest = useRef(0);
  const bug = kind === 'bug';

  useEffect(() => {
    const modal = dialog.current!;
    modal.showModal();
    const request = ++imageRequest.current;
    const { port1, port2 } = new MessageChannel();
    const timeout = window.setTimeout(() => {
      port1.close();
      if (request === imageRequest.current) setCapturing(false);
    }, 1800);
    port1.onmessage = ({ data }) => {
      window.clearTimeout(timeout);
      port1.close();
      if (request !== imageRequest.current) return;
      if (data instanceof Blob && data.type === 'image/png' && data.size > 0 && data.size <= 4 * 1024 ** 2) {
        setImage(data);
      }
      setCapturing(false);
    };
    // Only the current sandbox gets this private reply port. No other screen content is requested.
    frame.current?.contentWindow?.postMessage({ type: 'games-hub:capture' }, '*', [port2]);
    return () => {
      window.clearTimeout(timeout);
      port1.close();
      modal.close();
    };
  }, [frame]);

  useEffect(() => {
    if (!image) return;
    const url = URL.createObjectURL(image);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [image]);

  async function chooseImage(file: File) {
    const request = ++imageRequest.current;
    setCapturing(true);
    setError('');
    try {
      const png = await resizeScreenshot(file);
      if (request === imageRequest.current) setImage(png);
    } catch (err) {
      if (request === imageRequest.current) {
        setError(err instanceof Error ? err.message : '无法读取截图，请换一张图片。');
      }
    } finally {
      if (request === imageRequest.current) setCapturing(false);
    }
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (sending) return;
    if (!signedIn) return onLogin();
    if (!text.trim() || (bug && (capturing || !image))) return;
    setSending(true);
    setError('');
    try {
      await api.submitFeedback(game.id, kind, text.trim(), bug ? image : undefined);
      setSent(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : '提交失败，请稍后重试。');
    } finally {
      setSending(false);
    }
  }

  return (
    <dialog
      ref={dialog}
      aria-labelledby="console-title"
      className="m-auto max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-lg overflow-y-auto rounded-2xl border border-violet-300/25 bg-[#151428] text-slate-100 shadow-2xl shadow-black/60 backdrop:bg-[#060612]/75 backdrop:backdrop-blur-sm"
      onCancel={(e) => { e.preventDefault(); onClose(); }}
      onPaste={(e) => {
        const file = e.clipboardData.files[0];
        if (bug && !sending && !sent && file) {
          e.preventDefault();
          void chooseImage(file);
        }
      }}
    >
      <header className="flex items-center gap-3 border-b border-violet-300/15 px-5 py-4">
        <Terminal className="size-6 shrink-0 text-violet-300" aria-hidden />
        <div className="min-w-0 flex-1">
          <h2 id="console-title" className="font-heading text-lg font-semibold">运行时控制台</h2>
          <p className="truncate text-xs text-slate-400">{game.title}</p>
        </div>
        <button type="button" aria-label="关闭控制台" onClick={onClose}
          className="inline-flex size-9 cursor-pointer items-center justify-center rounded-lg text-slate-300 hover:bg-white/10">
          <X className="size-5" aria-hidden />
        </button>
      </header>
      {sent ? (
        <div className="flex flex-col items-center gap-4 px-5 py-8">
          <CheckCircle2 className="size-10 text-emerald-400" aria-hidden />
          <p role="status">{bug ? 'Bug 报告' : '建议'}已发送给开发者</p>
          <button type="button" className="cursor-pointer rounded-xl bg-violet-600 px-6 py-2.5 text-sm font-semibold hover:bg-violet-500" onClick={onClose}>
            继续游戏
          </button>
        </div>
      ) : (
        <form className="space-y-4 p-5" onSubmit={submit}>
          <div className="grid grid-cols-2 gap-1 rounded-xl bg-[#0b0b19] p-1">
            {(['suggestion', 'bug'] as const).map((type) => (
              <button
                key={type} type="button" disabled={sending} aria-pressed={type === kind}
                onClick={() => { setKind(type); setError(''); }}
                className={`inline-flex cursor-pointer items-center justify-center gap-2 rounded-lg py-2.5 text-sm font-medium ${type === kind ? 'bg-violet-500/25 text-violet-100 ring-1 ring-violet-400/40' : 'text-slate-400 hover:text-white'}`}
              >
                {type === 'bug' ? <Bug className="size-4" aria-hidden /> : <Lightbulb className="size-4" aria-hidden />}
                {type === 'bug' ? '报告 Bug' : '反馈建议'}
              </button>
            ))}
          </div>
          <div>
            <div className="mb-2 flex items-center justify-between text-sm">
              <label htmlFor="console-description">{bug ? '问题描述' : '你的建议'}</label>
              <span className="font-mono text-xs text-slate-400">{text.length} / 2000</span>
            </div>
            <textarea id="console-description" required disabled={sending} maxLength={2000}
              value={text} onChange={(e) => setText(e.target.value)}
              placeholder={bug ? '当时做了什么？出现了什么问题？' : '你希望游戏有哪些改进？'}
              className="block min-h-28 w-full resize-y rounded-xl border border-violet-300/20 bg-[#0b0b19] px-3 py-2.5 text-sm leading-relaxed placeholder:text-slate-500"
            />
          </div>
          {bug && (
            <div>
              <div className="mb-2 flex items-center justify-between gap-2 text-sm">
                <span className="inline-flex items-center gap-2"><Camera className="size-4" aria-hidden />游戏截图</span>
                <label className="inline-flex cursor-pointer items-center gap-1.5 rounded text-xs font-medium text-violet-300 hover:text-violet-200 focus-within:outline-2">
                  <ImagePlus className="size-4" aria-hidden />{image ? '替换截图' : '选择图片'}
                  <input className="sr-only" type="file" disabled={sending} accept="image/png,image/jpeg,image/webp"
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      if (file) void chooseImage(file);
                      e.target.value = '';
                    }}
                  />
                </label>
              </div>
              {preview && !capturing ? (
                <img src={preview} alt="待提交的游戏截图" className="max-h-52 w-full rounded-lg border border-white/10 bg-black object-contain" />
              ) : (
                <p role="status" className="rounded-lg border border-dashed border-violet-300/25 px-4 py-6 text-center text-sm text-slate-400">
                  {capturing ? '正在截取游戏画面…' : '未能自动截图，请粘贴截图或选择图片。'}
                </p>
              )}
            </div>
          )}
          {error && <p role="alert" className="text-sm text-rose-300">{error}</p>}
          <p className="text-xs leading-5 text-slate-400">
            {bug && '请确认截图中没有隐私信息。'}反馈仅作品作者可见。
          </p>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <button type="button" className="cursor-pointer rounded-lg py-2 text-sm text-slate-300 hover:text-white" onClick={onClose}>
              返回游戏 <kbd className="ml-1 rounded border border-white/15 px-1.5 text-xs">Esc</kbd>
            </button>
            <button type="submit" disabled={sending || (signedIn && (!text.trim() || (bug && (!image || capturing))))}
              formNoValidate={!signedIn}
              className="inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-xl bg-violet-600 px-5 text-sm font-semibold text-white hover:bg-violet-500 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Send className="size-4" aria-hidden />
              {!signedIn ? '登录后提交' : sending ? '发送中…' : bug ? '提交 Bug 报告' : '提交建议'}
            </button>
          </div>
        </form>
      )}
    </dialog>
  );
}
