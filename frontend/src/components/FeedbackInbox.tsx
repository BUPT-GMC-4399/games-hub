import { useEffect, useState } from 'react';
import { Bug, ChevronLeft, ChevronRight, ImageIcon, Lightbulb } from 'lucide-react';
import { api, feedbackScreenshotUrl, formatRelativeTime, type FeedbackPage, type ManagedGameCard } from '../api';

export function FeedbackInbox({ games }: { games: ManagedGameCard[] | null }) {
  const [gameId, setGameId] = useState('');
  const [offset, setOffset] = useState(0);
  const [page, setPage] = useState<FeedbackPage | null>(null);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    let active = true;
    setPage(null);
    setError('');
    api.gameFeedback(gameId, offset)
      .then((result) => { if (active) setPage(result); })
      .catch((err: Error) => { if (active) setError(err.message); });
    return () => { active = false; };
  }, [gameId, offset, retry]);

  return (
    <section id="player-feedback" className="mt-8" aria-labelledby="feedback-title">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <h2 id="feedback-title" className="font-heading text-xl font-semibold text-white">玩家反馈</h2>
        <select
          aria-label="按作品筛选反馈"
          className="max-w-full cursor-pointer truncate rounded-xl border border-violet-300/20 bg-[#151428] px-3 py-2 text-sm text-slate-200 sm:max-w-72"
          value={gameId}
          onChange={(e) => { setGameId(e.target.value); setOffset(0); }}
        >
          <option value="">全部作品</option>
          {games?.map((game) => <option key={game.id} value={game.id}>{game.title}</option>)}
        </select>
      </div>
      <div className="rounded-2xl border border-violet-300/15 bg-[#151428]">
        {error ? (
          <p role="alert" className="p-4 text-sm text-rose-300">
            {error} <button type="button" onClick={() => setRetry((n) => n + 1)} className="ml-2 cursor-pointer text-violet-200 underline">重试</button>
          </p>
        ) : !page ? (
          <p role="status" className="p-4 text-sm text-slate-400">正在加载反馈…</p>
        ) : page.items.length === 0 ? (
          <p className="px-4 py-6 text-sm text-slate-400">还没有收到反馈。玩家可以在试玩页打开控制台提交建议和 Bug 报告。</p>
        ) : (
          <ul className="divide-y divide-violet-300/12">
            {page.items.map((item) => {
              const bug = item.kind === 'bug';
              return (
                <li key={item.id} className="space-y-3 break-words p-4 sm:p-5">
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                    <span className={`inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-xs font-semibold ${bug ? 'bg-rose-400/10 text-rose-300' : 'bg-violet-400/15 text-violet-200'}`}>
                      {bug ? <Bug className="size-3.5" aria-hidden /> : <Lightbulb className="size-3.5" aria-hidden />}
                      {bug ? 'Bug 报告' : '建议'}
                    </span>
                    <h3 className="min-w-0 text-sm font-semibold text-slate-100">{item.game_title}</h3>
                    <span className="text-xs text-slate-400 sm:ml-auto">@{item.username}</span>
                    <time className="text-xs text-slate-400" dateTime={item.created_at} title={new Date(item.created_at).toLocaleString('zh-CN')}>
                      {formatRelativeTime(item.created_at)}
                    </time>
                  </div>
                  <p className="whitespace-pre-wrap text-sm leading-relaxed text-slate-200">{item.description}</p>
                  {bug && (
                    <a href={feedbackScreenshotUrl(item.id)} target="_blank" rel="noopener noreferrer"
                      className="inline-flex items-center gap-2 text-xs text-violet-300 hover:text-violet-100">
                      <img src={feedbackScreenshotUrl(item.id)} alt="" loading="lazy" className="h-14 w-24 rounded-lg border border-white/10 bg-black object-contain" />
                      <ImageIcon className="size-4" aria-hidden />查看截图
                    </a>
                  )}
                </li>
              );
            })}
          </ul>
        )}
        {(offset > 0 || page?.has_more) && (
          <div className="flex justify-between border-t border-violet-300/15 p-3 text-sm text-violet-200">
            <button type="button" className="inline-flex cursor-pointer items-center gap-1 p-2 disabled:opacity-40"
              disabled={!offset} onClick={() => setOffset(Math.max(0, offset - 20))}>
              <ChevronLeft className="size-4" aria-hidden />上一页
            </button>
            <button type="button" className="inline-flex cursor-pointer items-center gap-1 p-2 disabled:opacity-40"
              disabled={!page?.has_more} onClick={() => setOffset(offset + (page?.items.length ?? 0))}>
              下一页<ChevronRight className="size-4" aria-hidden />
            </button>
          </div>
        )}
      </div>
    </section>
  );
}
