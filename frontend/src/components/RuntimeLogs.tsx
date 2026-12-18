import { useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { api, type RuntimeLog } from '../api';

const levels = {
  error: ['错误', 'bg-rose-400/10 text-rose-300'],
  warn: ['警告', 'bg-amber-400/10 text-amber-200'],
  info: ['信息', 'bg-sky-400/10 text-sky-200'],
};

export function RuntimeLogs({ gameId }: { gameId: string }) {
  const [entries, setEntries] = useState<RuntimeLog[]>([]);
  const [error, setError] = useState(false);
  const [loading, setLoading] = useState(true);
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError(false);
    api.runtimeLogs(gameId, controller.signal)
      .then(items => { if (!controller.signal.aborted) setEntries(items); })
      .catch(() => { if (!controller.signal.aborted) setError(true); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [gameId, revision]);

  return (
    <div id={`logs-${gameId}`} className="mx-3 mb-3 rounded-xl border border-violet-300/10 bg-[#0F0F22] px-4 pb-2 text-xs sm:mx-4 sm:mb-4">
      <div className="flex items-center justify-between gap-2 text-slate-400">
        <p>最近 20 条试玩事件 · 仅作者可见</p>
        <button type="button" disabled={loading} onClick={() => setRevision(n => n + 1)}
          className="inline-flex min-h-11 shrink-0 cursor-pointer items-center gap-1.5 text-violet-200 hover:text-white disabled:opacity-60">
          <RefreshCw aria-hidden className={`size-3.5 ${loading ? 'animate-spin' : ''}`} />
          {loading ? '读取中' : '刷新'}
        </button>
      </div>
      {error ? <p role="alert" className="pb-2 text-rose-300">日志加载失败，请刷新重试。</p> :
        !entries.length && !loading ? <p role="status" className="pb-2 text-slate-300">暂无运行日志。发布后有人试玩时，日志会显示在这里。</p> :
        <ol className="max-h-80 divide-y divide-white/5 overflow-auto" aria-label="最近运行日志">
          {entries.map((entry, i) => {
            const [label, color] = levels[entry.level];
            return (
              <li key={i} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2.5">
                <time dateTime={entry.created_at} className="tabular-nums text-slate-400">
                  {new Date(entry.created_at).toLocaleString('zh-CN', { hour12: false })}
                </time>
                <span className={`rounded px-1.5 py-0.5 ${color}`}>{label}</span>
                <span className="order-last w-full wrap-anywhere leading-5 text-slate-200 sm:order-none sm:min-w-0 sm:flex-1">
                  {entry.message}
                </span>
                <span title={entry.bundle_id} className="font-mono text-slate-400">包 {entry.bundle_id.slice(0, 8)}</span>
              </li>
            );
          })}
        </ol>}
    </div>
  );
}
