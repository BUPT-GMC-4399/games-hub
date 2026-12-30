import { useEffect, useState } from 'react';
import { Gamepad2, Heart, MessageCircle, Pencil, Play, Plus, Settings, Terminal } from 'lucide-react';
import { AI_SLOP_CATEGORY, api, formatRelativeTime, type GameCardItem, type ManagedGameCard, type UserPublic } from '../api';
import { GeneratedCover } from '../components/GameCard';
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
    { label: '累计访问', icon: Play, value: publishedGames.reduce((sum, game) => sum + game.play_count, 0) },
    { label: '收到的评论', icon: MessageCircle, value: publishedGames.reduce((sum, game) => sum + game.comment_count, 0) },
    { label: '收到的点赞', icon: Heart, value: publishedGames.reduce((sum, game) => sum + game.like_count, 0) },
  ];

  return (
    <main className="mx-auto max-w-7xl px-4 pb-16 pt-8 sm:px-6">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <h1 className="hub-title">我的看板</h1>
          <p className="mt-1 break-words text-sm text-slate-400">{user.display_name} · @{user.username}</p>
        </div>
        <div className="grid w-full grid-cols-2 gap-2 sm:flex sm:w-auto sm:flex-wrap">
          <a href="#play-history" className="hub-btn px-3">
            <Gamepad2 className="size-4" aria-hidden /> 游玩历史
          </a>
          <a href="#player-feedback" className="hub-btn px-3">
            <MessageCircle className="size-4" aria-hidden /> 玩家反馈
          </a>
          <button type="button" onClick={() => onNavigate('/settings')} className="hub-btn px-3">
            <Settings className="h-4 w-4" aria-hidden="true" /> 个人配置
          </button>
          <button type="button" onClick={onOpenUpload} className="hub-btn hub-primary">
            <Plus className="h-4 w-4" aria-hidden="true" /> 上传作品
          </button>
        </div>
      </header>

      <section className="mt-6" aria-labelledby="game-stats">
        <h2 id="game-stats" className="sr-only">作品数据</h2>
        {statsError ? (
          <p role="status" className="text-sm text-slate-300">暂时无法加载作品数据。</p>
        ) : stats ? (
          <dl className="grid grid-cols-2 gap-3 md:grid-cols-4">
            {stats.map(({ icon: Icon, label, value }) => (
              <div key={label} className="min-w-0 hub-panel p-4 sm:p-5">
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

      <section className="mt-8" aria-labelledby="my-games">
        <h2 id="my-games" className="mb-3 text-xl font-semibold text-white">管理作品</h2>
        {error ? (
          <div className="hub-panel border-rose-400/25 p-5">
            <p role="alert" className="text-sm text-rose-300">{error}</p>
            <button type="button" className="hub-btn hub-primary" onClick={() => { setError(''); setStatsError(false); setRetry((n) => n + 1); }}>
              重试
            </button>
          </div>
        ) : !games ? (
          <p role="status" className="text-sm text-slate-300">正在加载作品…</p>
        ) : games.length === 0 ? (
          <p className="hub-panel p-5 text-sm text-slate-300">还没有作品。点击「上传作品」开始。</p>
        ) : (
          <ul className="divide-y divide-violet-300/12 hub-panel">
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
                      <GeneratedCover slug={game.slug} />
                    )}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block line-clamp-2 font-semibold text-white">{game.title}</span>
                    <span className="mt-1 block text-xs text-slate-400">
                      {game.category === AI_SLOP_CATEGORY && <span className="mr-2 text-violet-200">AI-Slop</span>}
                      更新于 {formatRelativeTime(game.updated_at)}
                    </span>
                  </span>
                  <GameStatusLabel status={game.status} />
                  {game.event_only && <span className="text-sm text-teal-200">仅活动展示</span>}
                  <span className="inline-flex shrink-0 items-center gap-1 text-sm font-medium text-violet-200">
                    <Pencil className="h-4 w-4" aria-hidden="true" /> 编辑
                  </span>
                </button>
                <button type="button" aria-expanded={logsFor === game.id}
                  aria-controls={logsFor === game.id ? `logs-${game.id}` : undefined}
                  aria-label={`${game.title} 运行日志`}
                  onClick={() => setLogsFor(logsFor === game.id ? null : game.id)}
                  className="hub-btn mx-3 mb-3 px-3 aria-expanded:bg-violet-400/15 sm:mr-4 sm:mb-0">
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
    </main>
  );
}
