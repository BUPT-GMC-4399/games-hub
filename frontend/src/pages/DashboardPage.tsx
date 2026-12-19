import { useEffect, useState } from 'react';
import { Gamepad2, Heart, MessageCircle, Pencil, Play, Plus, Settings, Terminal } from 'lucide-react';
import { api, formatRelativeTime, type GameCardItem, type ManagedGameCard, type UserPublic } from '../api';
import { GameStatusLabel } from '../components/GameStatusLabel';
import { FeedbackInbox } from '../components/FeedbackInbox';
import { PlayHistory } from '../components/PlayHistory';
import { RuntimeLogs } from '../components/RuntimeLogs';

interface DashboardPageProps {
  user: UserPublic;
  onNavigate: (path: string) => void;
  onOpenUpload: () => void;
}

export function DashboardPage({ user, onNavigate, onOpenUpload }: DashboardPageProps) {
  const [games, setGames] = useState<ManagedGameCard[] | null>(null);
  const [publishedGames, setPublishedGames] = useState<GameCardItem[] | null>(null);
  const [statsError, setStatsError] = useState(false);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const [logsFor, setLogsFor] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    api.listMyGames()
      .then((items) => { if (active) setGames(items); })
      .catch((err: Error) => { if (active) setError(err.message); });
    api.dashboard()
      .then((items) => { if (active) setPublishedGames(items); })
      .catch(() => { if (active) setStatsError(true); });
    return () => { active = false; };
  }, [retry]);

  const stats = publishedGames && [
    { label: '已发布作品数', icon: Gamepad2, value: publishedGames.length },
    { label: '累计访问（试玩页）', icon: Play, value: publishedGames.reduce((sum, game) => sum + game.play_count, 0) },
    { label: '收到的评论', icon: MessageCircle, value: publishedGames.reduce((sum, game) => sum + game.comment_count, 0) },
    { label: '收到的点赞', icon: Heart, value: publishedGames.reduce((sum, game) => sum + game.like_count, 0) },
  ];

  return (
    <main className="mx-auto max-w-6xl px-4 pb-16 pt-6 sm:px-6">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <h1 className="font-heading text-2xl font-bold text-white sm:text-3xl">我的看板</h1>
          <p className="mt-1 break-words text-sm text-slate-400">{user.display_name} · @{user.username}</p>
        </div>
        <div className="flex w-full flex-wrap gap-2 sm:w-auto">
          <a href="#play-history" className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-violet-300/20 bg-[#17162C] px-3 text-sm text-slate-200 hover:bg-[#211E3D]">
            <Gamepad2 className="size-4" aria-hidden /> 游玩历史
          </a>
          <a href="#player-feedback" className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-violet-300/20 bg-[#17162C] px-3 text-sm text-slate-200 hover:bg-[#211E3D]">
            <MessageCircle className="size-4" aria-hidden /> 玩家反馈
          </a>
          <button type="button" onClick={() => onNavigate('/settings')} className="inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-xl border border-violet-300/20 bg-[#17162C] px-3 text-sm text-slate-200 hover:bg-[#211E3D]">
            <Settings className="h-4 w-4" aria-hidden="true" /> 个人配置
          </button>
          <button type="button" onClick={onOpenUpload} className="inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-xl bg-violet-600 px-3 text-sm font-semibold text-white hover:bg-violet-500">
            <Plus className="h-4 w-4" aria-hidden="true" /> 上传作品
          </button>
        </div>
      </header>

      <section className="mt-6" aria-labelledby="my-games">
        <h2 id="my-games" className="mb-3 font-heading text-xl font-semibold text-white">管理作品</h2>
        {error ? (
          <div className="rounded-2xl border border-rose-400/25 bg-[#151428] p-5">
            <p role="alert" className="text-sm text-rose-300">{error}</p>
            <button type="button" className="mt-3 min-h-11 cursor-pointer rounded-xl bg-violet-600 px-4 text-sm font-semibold text-white" onClick={() => { setError(''); setStatsError(false); setRetry((n) => n + 1); }}>
              重试
            </button>
          </div>
        ) : !games ? (
          <p role="status" className="text-sm text-slate-300">正在加载作品…</p>
        ) : games.length === 0 ? (
          <p className="rounded-2xl border border-violet-300/15 bg-[#151428] p-5 text-sm text-slate-300">还没有作品。点击「上传作品」开始。</p>
        ) : (
          <ul className="divide-y divide-violet-300/12 rounded-2xl border border-violet-300/15 bg-[#151428]">
            {games.map((game) => (
              <li key={game.id} className="grid grid-cols-1 items-center sm:grid-cols-[minmax(0,1fr)_auto]">
                <button
                  type="button"
                  aria-label={`编辑 ${game.title}`}
                  onClick={() => onNavigate(`/manage/games/${game.id}`)}
                  className="flex w-full cursor-pointer items-center gap-2 rounded-xl p-3 text-left transition hover:bg-violet-400/10 focus-visible:outline-2 focus-visible:outline-violet-400 sm:gap-4 sm:p-4"
                >
                  <span className="hidden h-12 w-16 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-violet-400/10 text-violet-300 min-[360px]:flex sm:h-14 sm:w-24">
                    {game.cover_url ? (
                      <img src={game.cover_url} alt="" loading="lazy" className="h-full w-full object-cover" />
                    ) : (
                      <Gamepad2 className="h-5 w-5" aria-hidden="true" />
                    )}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block line-clamp-2 font-semibold text-white">{game.title}</span>
                    <span className="mt-1 block text-xs text-slate-400">更新于 {formatRelativeTime(game.updated_at)}</span>
                  </span>
                  <GameStatusLabel status={game.status} />
                  <span className="inline-flex shrink-0 items-center gap-1 text-sm font-medium text-violet-200">
                    <Pencil className="h-4 w-4" aria-hidden="true" /> 编辑
                  </span>
                </button>
                <button type="button" aria-expanded={logsFor === game.id}
                  aria-controls={logsFor === game.id ? `logs-${game.id}` : undefined}
                  aria-label={`${game.title} 运行日志`}
                  onClick={() => setLogsFor(logsFor === game.id ? null : game.id)}
                  className="mx-3 mb-3 inline-flex min-h-10 cursor-pointer items-center justify-center gap-1.5 rounded-lg border border-violet-300/15 px-3 text-sm text-violet-200 hover:bg-violet-400/10 aria-expanded:bg-violet-400/15 sm:mr-4 sm:mb-0">
                  <Terminal className="size-4" aria-hidden /> 运行日志
                </button>
                {logsFor === game.id && <div className="col-span-full"><RuntimeLogs gameId={game.id} /></div>}
              </li>
            ))}
          </ul>
        )}
      </section>

      <PlayHistory playerId={user.id} onNavigate={onNavigate} />

      <FeedbackInbox games={games} />

      <section className="mt-8" aria-labelledby="game-stats">
        <h2 id="game-stats" className="mb-3 font-heading text-xl font-semibold text-white">作品数据</h2>
        {statsError ? (
          <p role="status" className="text-sm text-slate-300">暂时无法加载作品数据。</p>
        ) : stats ? (
          <dl className="grid grid-cols-2 gap-3 md:grid-cols-4">
            {stats.map(({ icon: Icon, label, value }) => (
              <div key={label} className="min-w-0 rounded-2xl border border-violet-300/15 bg-[#151428] p-3 sm:p-4">
                <dt className="flex items-start gap-2 text-xs leading-5 text-slate-300 sm:text-sm">
                  <Icon className="h-4 w-4 shrink-0 text-violet-300" aria-hidden="true" /> {label}
                </dt>
                <dd className="mt-2 break-all font-mono-num text-2xl font-semibold text-white">{value.toLocaleString('zh-CN')}</dd>
              </div>
            ))}
          </dl>

        ) : (
          <p role="status" className="text-sm text-slate-300">正在加载作品数据…</p>
        )}
      </section>
    </main>
  );
}
