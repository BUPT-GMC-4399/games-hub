import { useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight, Download, Play, Trash2 } from 'lucide-react';
import { api, formatBytes, formatRelativeTime, type HistoryPage, type PlayerKind, type PlayerSlot } from '../api';

const button = 'inline-flex min-h-10 cursor-pointer items-center justify-center gap-1.5 rounded-lg border border-violet-300/20 px-3 text-sm text-violet-200 hover:bg-violet-400/10 disabled:cursor-default disabled:opacity-50';
const labels = { save: '云存档', custom: '自定义内容' };

function PlayerFiles({ gameId, playerId }: { gameId: string; playerId: string }) {
  const [kind, setKind] = useState<PlayerKind>('save');
  const [rows, setRows] = useState<PlayerSlot[]>();
  const [retry, setRetry] = useState(0);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    setError('');
    setRows(undefined);
    api.playerData<PlayerSlot[]>(gameId, playerId, JSON.stringify({ action: 'list', kind }), controller.signal)
      .then(data => { if (!controller.signal.aborted) setRows(data); })
      .catch(err => { if (!controller.signal.aborted) setError(err.message); });
    return () => controller.abort();
  }, [gameId, playerId, kind, retry]);

  async function run(task: () => Promise<void>) {
    setBusy(true);
    setError('');
    try {
      await task();
    } catch (err) {
      setError(err instanceof Error ? err.message : '操作失败，请重试');
    } finally {
      setBusy(false);
    }
  }

  async function download(slot: string) {
    const result = await api.playerData<{ data: unknown } | null>(gameId, playerId,
      JSON.stringify({ action: 'load', kind, slot }));
    if (!result) throw new Error('数据已删除');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(result.data)], { type: 'application/json' }));
    a.download = `${labels[kind]}-${slot}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  async function importFile(file: File) {
    if (file.size > 256 * 1024) throw new Error('文件不能超过 256 KiB');
    const slot = window.prompt('保存为新名称（最多 64 个字符）', file.name.replace(/\.json$/i, '').replace(/^(云存档|自定义内容)-/, ''));
    if (slot === null) return;
    let data: unknown;
    try {
      data = JSON.parse(await file.text());
    } catch {
      throw new Error('请选择有效的 JSON 文件');
    }
    await api.playerData(gameId, playerId, JSON.stringify({ action: 'save', kind, slot: slot.trim(), data }));
    setRetry(n => n + 1);
  }

  async function remove({ slot, version }: PlayerSlot) {
    if (!window.confirm(`永久删除${labels[kind]}「${slot}」？所有设备都将失去这份数据。`)) return;
    await api.playerData(gameId, playerId, JSON.stringify({ action: 'delete', kind, slot, version }));
    setRows(current => current?.filter(row => row.slot !== slot));
  }

  return (
    <div className="mt-3 rounded-xl bg-black/20 p-3">
      <div className="flex flex-wrap items-center gap-2">
        {(['save', 'custom'] as const).map(type => (
          <button key={type} type="button" disabled={busy} aria-pressed={kind === type}
            className={button + ' aria-pressed:border-violet-400 aria-pressed:bg-violet-500/20'}
            onClick={() => setKind(type)}>{labels[type]}</button>
        ))}
        <label className={button + ' ml-auto focus-within:ring-2'}>
          导入 JSON
          <input type="file" className="sr-only" accept=".json,application/json" disabled={busy}
            onChange={e => {
              const file = e.target.files?.[0];
              e.target.value = '';
              if (file) void run(() => importFile(file));
            }} />
        </label>
      </div>
      <p className="mt-3 text-xs leading-5 text-slate-400">仅接入云存储的游戏能读写这些数据。导入前请确认文件适用于此游戏，避免包含个人信息。</p>
      {error && <p role="alert" className="mt-2 text-sm text-rose-300">{error}
        <button type="button" onClick={() => setRetry(n => n + 1)} className="ml-2 cursor-pointer underline">刷新</button>
      </p>}
      {!rows && !error && <p role="status" className="mt-2 text-sm text-slate-400">正在读取…</p>}
      {rows?.length === 0 && <p className="mt-2 text-sm text-slate-300">暂无{labels[kind]}</p>}
      {rows?.map(row => (
        <div key={row.slot} className="mt-3 flex flex-wrap items-center gap-2 border-t border-white/10 pt-3">
          <div className="mr-auto min-w-0">
            <p className="break-all text-sm text-white">{row.slot}</p>
            <p className="text-xs text-slate-400">{formatBytes(row.bytes)} · {formatRelativeTime(row.updated_at)}</p>
          </div>
          <button type="button" disabled={busy} className={button} onClick={() => run(() => download(row.slot))}>
            <Download className="size-4" aria-hidden /> 导出
          </button>
          <button type="button" disabled={busy} className={button + ' text-rose-300'} onClick={() => run(() => remove(row))}>
            <Trash2 className="size-4" aria-hidden /> 删除
          </button>
        </div>
      ))}
    </div>
  );
}

export function PlayHistory({ playerId, onNavigate }: { playerId: string; onNavigate: (path: string) => void }) {
  const [page, setPage] = useState<HistoryPage>();
  const [offset, setOffset] = useState(0);
  const [retry, setRetry] = useState(0);
  const [error, setError] = useState('');
  const [expanded, setExpanded] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    setError('');
    setPage(undefined);
    setExpanded('');
    api.history(offset, controller.signal)
      .then(data => { if (!controller.signal.aborted) setPage(data); })
      .catch(err => { if (!controller.signal.aborted) setError(err.message); });
    return () => controller.abort();
  }, [offset, retry]);

  return (
    <section id="play-history" className="mt-8 scroll-mt-20" aria-labelledby="history-title">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 id="history-title" className="font-heading text-xl font-semibold text-white">游玩历史</h2>
        {(offset > 0 || page?.has_more) && <div className="flex gap-2">
          <button className={button} disabled={!offset} onClick={() => setOffset(offset - 10)} aria-label="上一页游玩历史"><ChevronLeft className="size-4" /></button>
          <button className={button} disabled={!page?.has_more} onClick={() => setOffset(offset + 10)} aria-label="下一页游玩历史"><ChevronRight className="size-4" /></button>
        </div>}
      </div>
      <div className="divide-y divide-violet-300/12 rounded-2xl border border-violet-300/15 bg-[#151428]">
        {error ? <p role="alert" className="p-4 text-sm text-rose-300">{error}
          <button className="ml-2 cursor-pointer underline" onClick={() => setRetry(n => n + 1)}>重试</button>
        </p> : !page ? <p role="status" className="p-4 text-sm text-slate-400">正在加载历史…</p>
          : !page.items.length ? <p className="p-4 text-sm text-slate-400">还没有游玩记录。登录后打开游戏即可记录。</p>
          : page.items.map(item => (
            <div key={item.game_id} className="p-4">
              <div className="flex flex-wrap items-center gap-2">
                <div className="mr-auto min-w-0 w-full sm:w-auto sm:flex-1">
                  <h3 className="break-words font-semibold text-white">{item.title}</h3>
                  <p className="mt-1 text-xs text-slate-400">上次游玩 {formatRelativeTime(item.last_played_at)} · 共 {item.plays} 次</p>
                </div>
                <button className={button} aria-expanded={expanded === item.game_id}
                  onClick={() => setExpanded(expanded === item.game_id ? '' : item.game_id)}>存档与自定义内容</button>
                <button className={button + ' bg-violet-600 text-white hover:bg-violet-500'}
                  onClick={() => onNavigate(`/play/${item.slug}`)}><Play className="size-4" aria-hidden /> 继续游玩</button>
              </div>
              {expanded === item.game_id && <PlayerFiles playerId={playerId} gameId={item.game_id} />}
            </div>
          ))}
      </div>
    </section>
  );
}
