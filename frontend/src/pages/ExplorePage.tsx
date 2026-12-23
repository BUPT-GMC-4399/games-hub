import { useEffect, useState } from 'react';
import {
  FileCode2,
  Flame,
  FolderArchive,
  Globe,
  Heart,
  Layers,
  Lock,
  Play,
  Plus,
  Sparkles,
  Users,
} from 'lucide-react';
import { api, type GameCardItem, type SpaceView, type UserPublic } from '../api';
import { GameCard } from '../components/GameCard';

interface ExplorePageProps {
  user: UserPublic | null;
  searchQuery: string;
  refreshKey: number;
  onOpenGame: (game: GameCardItem) => void;
  onOpenAuthor: (username: string) => void;
  onOpenUpload: () => void;
  onOpenAuth: (mode: 'login' | 'register') => void;
}

const SORTS = [
  { id: 'trending', label: '热门精选', icon: Flame },
  { id: 'newest', label: '最新发布', icon: Sparkles },
  { id: 'plays', label: '最多游玩', icon: Play },
  { id: 'likes', label: '最多点赞', icon: Heart },
] as const;

const HERO_FEATURES = [
  { icon: FileCode2, color: 'bg-emerald-400/10 text-emerald-300', title: '单 HTML', detail: '单文件即传即玩' },
  { icon: FolderArchive, color: 'bg-amber-400/10 text-amber-300', title: 'ZIP 工程', detail: '支持多资源与 WebGL' },
  { icon: Users, color: 'bg-rose-400/10 text-rose-300', title: '创作者社交', detail: '点赞、评论与关注' },
];

export function ExplorePage({
  user,
  searchQuery,
  refreshKey,
  onOpenGame,
  onOpenAuthor,
  onOpenUpload,
  onOpenAuth,
}: ExplorePageProps) {
  const [sort, setSort] = useState<string>('trending');
  const [followingOnly, setFollowingOnly] = useState(false);
  const [space, setSpace] = useState<SpaceView>('surface');
  const [spaceTag, setSpaceTag] = useState<'' | 'restricted' | 'nsfw'>('');
  const [games, setGames] = useState<GameCardItem[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);

  const canAccessPrivate = Boolean(user?.can_access_private_space);

  useEffect(() => {
    if (!canAccessPrivate && space !== 'surface') {
      setSpace('surface');
      setSpaceTag('');
    }
  }, [canAccessPrivate, space]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);

    const effectiveSpace: SpaceView = canAccessPrivate ? space : 'surface';

    const timer = setTimeout(() => {
      api
        .listGames({
          q: searchQuery.trim() || undefined,
          sort,
          following: followingOnly ? true : undefined,
          space: effectiveSpace,
          space_tag: effectiveSpace === 'private' && spaceTag ? spaceTag : undefined,
          limit: 36,
        })
        .then((res) => {
          if (cancelled) return;
          setGames(res.items);
          setTotal(res.total);
        })
        .catch((err) => {
          if (!cancelled) setError(err instanceof Error ? err.message : '加载失败');
        })
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
    }, searchQuery ? 180 : 0);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [searchQuery, sort, followingOnly, space, spaceTag, canAccessPrivate, refreshKey, retry]);

  return (
    <main className="mx-auto max-w-7xl px-4 pb-16 pt-6 sm:px-6">
      {/* Compact Arcade Hero */}
      <section aria-labelledby="explore-title" className="relative overflow-hidden rounded-3xl border border-violet-400/20 bg-gradient-to-br from-[#171433] via-[#131227] to-[#1A1228] p-5 sm:p-8 lg:p-10">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -right-24 -top-24 h-72 w-72 rounded-full bg-violet-600/20 blur-3xl"
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -bottom-24 left-1/3 h-64 w-64 rounded-full bg-rose-500/15 blur-3xl"
        />

        <div className="relative grid items-center gap-6 lg:grid-cols-2 lg:gap-8">
          <div className="min-w-0">
            <h1 id="explore-title" className="text-2xl font-bold leading-tight tracking-tight text-white min-[375px]:text-3xl sm:text-4xl xl:text-5xl">
              <span className="block">上传游戏，</span><span className="block text-violet-100">与同好一起碰撞火花</span>
            </h1>
            <button
              type="button"
              onClick={() => (user ? onOpenUpload() : onOpenAuth('register'))}
              className="mt-5 inline-flex h-11 cursor-pointer items-center gap-2 rounded-xl bg-gradient-to-r from-violet-700 to-rose-700 px-5 text-sm font-semibold text-white shadow-lg shadow-violet-700/30 transition hover:brightness-110 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-400"
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              {user ? '上传我的作品' : '免费注册并上传'}
            </button>
          </div>

          <ul className="grid grid-cols-3 gap-2 sm:gap-3">
            {HERO_FEATURES.map(({ icon: Icon, color, title, detail }) => (
              <li key={title} className="min-w-0 rounded-2xl border border-violet-300/15 bg-[#0F0E22]/75 px-1 py-3 text-center sm:p-4 sm:text-left">
                <span className={`inline-flex size-9 items-center justify-center rounded-xl ${color}`}>
                  <Icon className="h-5 w-5" aria-hidden="true" />
                </span>
                <p className="mt-1.5 font-heading text-xs font-semibold text-slate-100 sm:mt-3 sm:text-sm">{title}</p>
                <p className="mt-1 hidden text-xs leading-relaxed text-slate-400 sm:block">{detail}</p>
              </li>
            ))}
          </ul>
        </div>
      </section>

      {canAccessPrivate && (
        <section
          aria-label="表空间与里空间切换"
          className="mt-6 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-violet-300/18 bg-[#141326] p-2.5"
        >
          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                { id: 'surface', label: '表空间', icon: Globe },
                { id: 'private', label: '里空间', icon: Lock },
                { id: 'all', label: '全部', icon: Layers },
              ] as const
            ).map(({ id, label, icon: Icon }) => {
              const active = space === id;
              return (
                <button
                  key={id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => {
                    setSpace(id);
                    if (id !== 'private') setSpaceTag('');
                  }}
                  className={`inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-xl px-3.5 text-xs font-semibold transition ${
                    active
                      ? id === 'private'
                        ? 'bg-rose-600 text-white shadow'
                        : 'bg-violet-600 text-white shadow'
                      : 'text-slate-300 hover:bg-white/5 hover:text-white'
                  }`}
                >
                  <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                  {label}
                </button>
              );
            })}
          </div>

          {space === 'private' && (
            <div className="flex flex-wrap items-center gap-1.5">
              {(
                [
                  { id: '', label: '全部里空间' },
                  { id: 'restricted', label: 'Restricted' },
                  { id: 'nsfw', label: 'NSFW' },
                ] as const
              ).map(({ id, label }) => {
                const active = spaceTag === id;
                return (
                  <button
                    key={id || 'all-private'}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setSpaceTag(id)}
                    className={`inline-flex h-8 cursor-pointer items-center rounded-lg border px-2.5 text-xs font-medium transition ${
                      active
                        ? 'border-rose-400/50 bg-rose-500/20 text-rose-100'
                        : 'border-violet-300/15 text-slate-300 hover:border-violet-400/40 hover:text-white'
                    }`}
                  >
                    {label}
                  </button>
                );
              })}
            </div>
          )}
        </section>
      )}

      <section aria-label="作品排序与关注" className="mt-7 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1.5 rounded-xl border border-violet-300/14 bg-[#141326] p-1">
          {SORTS.map((s) => {
            const Icon = s.icon;
            const active = !followingOnly && sort === s.id;
            return (
              <button
                key={s.id}
                type="button"
                aria-pressed={active}
                onClick={() => {
                  setFollowingOnly(false);
                  setSort(s.id);
                }}
                className={`inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-lg px-3 text-xs font-semibold transition ${
                  active
                    ? 'bg-violet-600 text-white shadow'
                    : 'text-slate-300 hover:bg-white/5 hover:text-white'
                }`}
              >
                <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                {s.label}
              </button>
            );
          })}
          <button
            type="button"
            aria-pressed={followingOnly}
            onClick={() => {
              if (!user) {
                onOpenAuth('login');
                return;
              }
              setFollowingOnly(true);
            }}
            className={`inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-lg px-3 text-xs font-semibold transition ${
              followingOnly
                ? 'bg-rose-500 text-white shadow'
                : 'text-slate-300 hover:bg-white/5 hover:text-white'
            }`}
          >
            <Users className="h-3.5 w-3.5" aria-hidden="true" />
            我的关注
          </button>
        </div>

        {!loading && !error && <span role="status" className="ml-auto text-xs text-slate-400 font-mono-num">共 {total} 款作品</span>}
      </section>

      {/* Grid */}
      <section className="mt-6">
        {error ? (
          <div className="rounded-2xl border border-rose-500/35 bg-rose-500/10 p-6 text-center text-sm text-rose-200">
            <p role="alert">{error}</p>
            <button type="button" onClick={() => setRetry((n) => n + 1)} className="mt-3 min-h-11 cursor-pointer rounded-xl bg-violet-600 px-4 font-semibold text-white hover:bg-violet-500">
              重试
            </button>
          </div>
        ) : loading ? (
          <div role="status" className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
            <span className="sr-only">正在加载作品…</span>
            {Array.from({ length: 8 }).map((_, i) => (
              <div
                key={i}
                aria-hidden="true"
                className="h-72 animate-pulse rounded-2xl border border-violet-300/10 bg-[#151428]"
              />
            ))}
          </div>
        ) : games.length === 0 ? (
          <div className="flex flex-col items-center justify-center rounded-3xl border border-dashed border-violet-300/20 bg-[#141326]/70 px-6 py-16 text-center">
            <Sparkles className="h-9 w-9 text-violet-400" aria-hidden="true" />
            <h2 className="mt-3 font-heading text-lg font-semibold text-slate-100">
              {followingOnly ? '你关注的创作者还没有发布作品' : '暂时没有匹配的网页游戏'}
            </h2>
            <p className="mt-1 text-sm text-slate-400">
              {followingOnly
                ? '去热门广场探索并关注更多创作者吧'
                : '换个关键词试试，或者上传你的网页游戏。'}
            </p>
            <button
              type="button"
              onClick={() => (user ? onOpenUpload() : onOpenAuth('register'))}
              className="mt-5 inline-flex h-10 cursor-pointer items-center gap-1.5 rounded-xl bg-violet-600 px-4 text-sm font-semibold text-white transition hover:bg-violet-500"
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              上传作品
            </button>
          </div>
        ) : (
          <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
            {games.map((g) => (
              <GameCard
                key={g.id}
                game={g}
                onOpenGame={onOpenGame}
                onOpenAuthor={onOpenAuthor}
              />
            ))}
          </div>
        )}
      </section>
    </main>
  );
}
