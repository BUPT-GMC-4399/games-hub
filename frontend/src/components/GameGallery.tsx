import { useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Expand, Film, Play, X } from 'lucide-react';
import { showcaseUrl, type GameDetail } from '../api';

const control = 'inline-grid size-9 place-items-center rounded-lg border border-white/15 bg-black/40 text-white hover:bg-violet-600 focus-visible:outline-2 focus-visible:outline-violet-300';

export function GameGallery({ game }: { game: GameDetail }) {
  const [selected, select] = useState(0);
  const [videoError, setVideoError] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const rail = useRef<HTMLDivElement>(null);
  const { trailer, screenshots = [] } = game.showcase ?? {};
  const entries = [
    ...(trailer ? [{ ...trailer, label: '预告片', video: true }] : []),
    ...screenshots.map((asset, i) => ({ ...asset, label: '宣传图 ' + (i + 1), video: false })),
  ];
  if (!entries.length) return null;
  const index = Math.min(selected, entries.length - 1);
  const active = entries[index];
  const src = showcaseUrl(game.id, active);
  const poster = game.cover_url ?? (screenshots[0] && showcaseUrl(game.id, screenshots[0]));
  function move(delta: number) {
    const next = (index + delta + entries.length) % entries.length;
    select(next);
    rail.current?.children[next]?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }
  return (
    <section id="game-gallery" tabIndex={-1} aria-label="游戏影像"
      className="overflow-hidden rounded-2xl border border-violet-300/15 bg-[#151428] focus-visible:outline-violet-300">
      <div className="flex items-center justify-between gap-3 px-4 py-3">
        <h2 aria-live="polite" className="flex items-center gap-2 font-heading font-semibold text-white">
          <Film className="size-4 text-violet-300" aria-hidden />{active.label}
        </h2>
        {entries.length > 1 && <div className="flex items-center gap-2">
          <span className="mr-1 text-xs tabular-nums text-slate-300">{index + 1} / {entries.length}</span>
          <button className={control} onClick={() => move(-1)} aria-label="上一项"><ChevronLeft size={18} /></button>
          <button className={control} onClick={() => move(1)} aria-label="下一项"><ChevronRight size={18} /></button>
        </div>}
      </div>
      {active.video ? (
        <>
          <video controls playsInline preload={poster ? 'none' : 'metadata'} src={src} poster={poster} aria-label={game.title + ' 预告片'}
            onError={() => setVideoError(true)} onCanPlay={() => setVideoError(false)}
            className="aspect-video w-full bg-black object-contain" />
          {videoError && <p role="status" className="px-4 py-2 text-sm text-amber-200">预告片无法播放，请刷新页面或换用其他浏览器。</p>}
        </>
      ) : (
        <button type="button" aria-label="放大查看宣传图" aria-haspopup="dialog"
          onClick={() => dialog.current?.showModal()} className="relative block aspect-video w-full cursor-zoom-in bg-black">
          <img className="size-full object-contain" loading="lazy" src={src} alt={game.title + ' · ' + active.label} />
          <Expand size={32} className="absolute right-3 bottom-3 rounded-lg bg-black/70 p-2 text-white" />
        </button>
      )}
      {entries.length > 1 && <div ref={rail} className="flex gap-2 overflow-x-auto p-3">
        {entries.map((entry, i) => (
          <button key={entry.file} type="button" aria-label={'查看' + entry.label} aria-pressed={index === i}
            onClick={() => select(i)}
            className="relative aspect-video w-24 shrink-0 overflow-hidden rounded-lg border-2 border-transparent bg-black/40 opacity-65 hover:opacity-100 aria-pressed:border-violet-400 aria-pressed:opacity-100 sm:w-32">
            <img loading="lazy" src={entry.video ? poster : showcaseUrl(game.id, entry)} alt="" className="size-full object-cover" />
            {entry.video && <span className="absolute inset-0 grid place-items-center bg-black/30 text-white">
              <Play size={24} fill="currentColor" aria-hidden />
            </span>}
          </button>
        ))}
      </div>}
      <dialog ref={dialog} aria-label="宣传图大图" className="m-auto max-h-[96dvh] max-w-[96vw] bg-transparent backdrop:bg-black/90"
        onClick={e => { if (e.target === dialog.current) dialog.current?.close(); }}>
        {!active.video && <img src={src} alt={active.label} className="h-[92dvh] w-[94vw] object-contain" />}
        <button type="button" className={control + ' absolute right-2 top-2'} aria-label="关闭大图" onClick={() => dialog.current?.close()}><X size={20} /></button>
      </dialog>
    </section>
  );
}
