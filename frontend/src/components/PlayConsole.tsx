import { useEffect, useRef, useState, type RefObject } from 'react';
import { Bug, Camera, CheckCircle2, Lightbulb, Send, Terminal, X } from 'lucide-react';
import { AI_SLOP_CATEGORY, api, type FeedbackKind, type GameCardItem } from '../api';

interface PlayConsoleProps {
  game: GameCardItem;
  frame: RefObject<HTMLIFrameElement | null>;
  signedIn: boolean;
  onLogin: () => void;
  onClose: () => void;
}

export function PlayConsole({ game, frame, signedIn, onLogin, onClose }: PlayConsoleProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const supportsBugs = game.category !== AI_SLOP_CATEGORY;
  const [kind, setKind] = useState<FeedbackKind>('suggestion');
  const [text, setText] = useState('');
  const [image, setImage] = useState<Blob>();
  const [preview, setPreview] = useState('');
  const [capturing, setCapturing] = useState(supportsBugs);
  const [error, setError] = useState('');
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState(false);
  const [retry, setRetry] = useState(0);
  const ready = !capturing || retry > 0;
  const bug = supportsBugs && kind === 'bug';

  useEffect(() => {
    const modal = dialog.current!;
    // A focus change can redraw or pause the frame before the capture request arrives.
    if (ready) modal.showModal();
    return () => modal.close();
  }, [ready]);

  useEffect(() => {
    if (!supportsBugs) return;
    let active = true;
    const { port1, port2 } = new MessageChannel();
    const timeout = window.setTimeout(() => {
      port1.close();
      active = false;
      setCapturing(false);
    }, 1800);
    port1.onmessage = ({ data }) => {
      window.clearTimeout(timeout);
      port1.close();
      if (!active) return;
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
      active = false;
    };
  }, [frame, retry, supportsBugs]);

  useEffect(() => {
    if (!image) return;
    const url = URL.createObjectURL(image);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [image]);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (sending) return;
    if (!signedIn) return onLogin();
    if (!text.trim() || (bug && (capturing || !image))) return;
    setSending(true);
    setError('');
    try {
      await api.submitFeedback(game.id, bug ? 'bug' : 'suggestion', text.trim(), bug ? image : undefined);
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
      className="hub-panel m-auto max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-lg overflow-y-auto text-slate-100 shadow-2xl shadow-black/60 backdrop:bg-black/75"
      onCancel={(e) => { e.preventDefault(); onClose(); }}
    >
      <header className="flex items-center gap-3 border-b border-violet-300/15 px-5 py-4">
        <Terminal className="size-6 shrink-0 text-violet-300" aria-hidden />
        <div className="min-w-0 flex-1">
          <h2 id="console-title" className="font-heading text-lg font-semibold">运行时控制台</h2>
          <p className="truncate text-xs text-slate-400">{game.title}</p>
        </div>
        <button type="button" aria-label="关闭控制台" onClick={onClose}
          className="inline-flex size-11 items-center justify-center rounded-lg text-slate-300 hover:bg-white/10">
          <X className="size-5" aria-hidden />
        </button>
      </header>
      {sent ? (
        <div className="flex flex-col items-center gap-4 px-5 py-8">
          <CheckCircle2 className="size-10 text-emerald-400" aria-hidden />
          <p role="status">{bug ? 'Bug 报告' : '建议'}已发送给开发者</p>
          <button type="button" className="hub-btn hub-primary" onClick={onClose}>
            继续游戏
          </button>
        </div>
      ) : (
        <form className="space-y-4 p-5" onSubmit={submit}>
          {supportsBugs ? (
            <div className="grid grid-cols-2 gap-2 rounded-xl bg-(--color-background) p-1">
              {(['suggestion', 'bug'] as const).map((type) => (
                <button
                  key={type} type="button" disabled={sending} aria-pressed={type === kind}
                  onClick={() => { setKind(type); setError(''); }}
                  className="inline-flex min-h-11 items-center justify-center gap-2 rounded-lg text-sm font-medium text-slate-300 hover:text-white aria-pressed:bg-violet-500/25 aria-pressed:text-violet-100 aria-pressed:ring-1 aria-pressed:ring-violet-400/40"
                >
                  {type === 'bug' ? <Bug className="size-4" aria-hidden /> : <Lightbulb className="size-4" aria-hidden />}
                  {type === 'bug' ? '报告 Bug' : '反馈建议'}
                </button>
              ))}
            </div>
          ) : (
            <p className="flex items-center gap-2 rounded-xl bg-violet-400/10 px-3 py-3 text-sm text-violet-100">
              <Lightbulb className="size-4 shrink-0" aria-hidden />此作品仅接收建议，不截取画面。
            </p>
          )}
          <div>
            <div className="mb-2 flex items-center justify-between text-sm">
              <label htmlFor="console-description">{bug ? '问题描述' : '你的建议'}</label>
              <span className="font-mono text-xs text-slate-400">{text.length} / 2000</span>
            </div>
            <textarea id="console-description" required disabled={sending} maxLength={2000}
              value={text} onChange={(e) => setText(e.target.value)}
              placeholder={bug ? '当时做了什么？出现了什么问题？' : '你希望游戏有哪些改进？'}
              className="hub-input block min-h-28 resize-y leading-relaxed"
            />
          </div>
          {bug && (
            <div>
              <div className="mb-2 flex items-center justify-between gap-2 text-sm">
                <span className="inline-flex items-center gap-2"><Camera className="size-4" aria-hidden />游戏截图</span>
                {!capturing && !image && (
                  <button type="button" className="min-h-11 text-sm text-violet-300 hover:text-white"
                    onClick={() => { setCapturing(true); setRetry(n => n + 1); }}>
                    重新截取当前画面
                  </button>
                )}
              </div>
              {preview && !capturing ? (
                <img src={preview} alt="待提交的游戏截图" className="max-h-52 w-full rounded-lg border border-white/10 bg-black object-contain" />
              ) : (
                <p role="status" className="rounded-lg border border-dashed border-violet-300/25 px-4 py-6 text-center text-sm text-slate-400">
                  {capturing ? '正在截取游戏画面…' : '无法读取游戏画面，请重试或返回游戏重新打开控制台。'}
                </p>
              )}
            </div>
          )}
          {error && <p role="alert" className="text-sm text-rose-300">{error}</p>}
          <p className="text-xs leading-5 text-slate-400">
            {bug && '请确认截图中没有隐私信息。'}反馈仅作品作者可见。
          </p>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <button type="button" className="min-h-11 rounded-lg py-2 text-sm text-slate-300 hover:text-white" onClick={onClose}>
              返回游戏 <kbd className="ml-1 rounded border border-white/15 px-1.5 text-xs">Esc</kbd>
            </button>
            <button type="submit" disabled={sending || (signedIn && (!text.trim() || (bug && (!image || capturing))))}
              formNoValidate={!signedIn}
              className="hub-btn hub-primary"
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
