import { useEffect, useState } from 'react';
import { FolderOpen, Gamepad2, Heart, MessageCircle, Play, Plus, Settings } from 'lucide-react';
import { api, type GameCardItem, type UserPublic } from '../api';
import { GameCard } from '../components/GameCard';

interface DashboardPageProps {
  user: UserPublic;
  onNavigate: (path: string) => void;
  onOpenUpload: () => void;
}

export function DashboardPage({ user, onNavigate, onOpenUpload }: DashboardPageProps) {
  const [games, setGames] = useState<GameCardItem[] | null>(null);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    let active = true;
    api.dashboard()
      .then((items) => { if (active) setGames(items); })
      .catch((err: Error) => { if (active) setError(err.message); });
    return () => { active = false; };
  }, [retry]);

  const stats = games && [
    { label: '已发布作品数', icon: Gamepad2, value: games.length },
    { label: '累计访问（试玩页）', icon: Play, value: games.reduce((sum, game) => sum + game.play_count, 0) },
    { label: '收到的评论', icon: MessageCircle, value: games.reduce((sum, game) => sum + game.comment_count, 0) },
    { label: '收到的点赞', icon: Heart, value: games.reduce((sum, game) => sum + game.like_count, 0) },
  ];

  return (
    <main className="mx-auto max-w-6xl px-4 pb-16 pt-6 sm:px-6">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <h1 className="font-heading text-2xl font-bold text-white sm:text-3xl">我的看板</h1>
          <p className="mt-1 break-words text-sm text-slate-400">{user.display_name} · @{user.username}</p>
        </div>
        <div className="flex w-full flex-wrap gap-2 sm:w-auto">
          <button type="button" onClick={() => onNavigate('/settings')} className="inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-xl border border-violet-300/20 bg-[#17162C] px-3 text-sm text-slate-200 hover:bg-[#211E3D]">
            <Settings className="h-4 w-4" aria-hidden="true" /> 个人配置
          </button>
          <button type="button" onClick={() => onNavigate('/manage/games')} className="inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-xl border border-violet-300/20 bg-[#17162C] px-3 text-sm text-slate-200 hover:bg-[#211E3D]">
            <FolderOpen className="h-4 w-4" aria-hidden="true" /> 管理作品
          </button>
          <button type="button" onClick={onOpenUpload} className="inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-xl bg-violet-600 px-3 text-sm font-semibold text-white hover:bg-violet-500">
            <Plus className="h-4 w-4" aria-hidden="true" /> 上传作品
          </button>
        </div>
      </header>

      {error ? (
        <div className="mt-6 rounded-2xl border border-rose-400/25 bg-[#151428] p-5">
          <p role="alert" className="text-sm text-rose-300">{error}</p>
          <button type="button" className="mt-3 min-h-11 cursor-pointer rounded-xl bg-violet-600 px-4 text-sm font-semibold text-white" onClick={() => { setError(''); setRetry((n) => n + 1); }}>
            重试
          </button>
        </div>
      ) : !games || !stats ? (
        <p role="status" className="mt-6 text-sm text-slate-300">正在加载作品…</p>
      ) : (
        <>
          <dl className="mt-6 grid grid-cols-2 gap-3 md:grid-cols-4">
            {stats.map(({ icon: Icon, label, value }) => (
              <div key={label} className="min-w-0 rounded-2xl border border-violet-300/15 bg-[#151428] p-3 sm:p-4">
                <dt className="flex items-start gap-2 text-xs leading-5 text-slate-300 sm:text-sm">
                  <Icon className="h-4 w-4 shrink-0 text-violet-300" aria-hidden="true" /> {label}
                </dt>
                <dd className="mt-2 break-all font-mono-num text-2xl font-semibold text-white">{value.toLocaleString('zh-CN')}</dd>
              </div>
            ))}
          </dl>

          <section className="mt-8" aria-labelledby="my-games">
            <h2 id="my-games" className="mb-4 font-heading text-xl font-semibold text-white">已发布作品</h2>
            {games.length ? (
              <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                {games.map((game) => (
                  <GameCard key={game.id} game={game} onOpenGame={(slug) => onNavigate(`/play/${slug}`)} onOpenAuthor={(name) => onNavigate(`/u/${name}`)} />
                ))}
              </div>
            ) : (
              <p className="rounded-2xl border border-violet-300/15 bg-[#151428] p-5 text-sm text-slate-300">还没有已发布的作品。</p>
            )}
          </section>
        </>
      )}
    </main>
  );
}
