import { useEffect, useState } from 'react';
import {
  FileCode2,
  Flame,
  FolderArchive,
  Heart,
  Play,
  Plus,
  Sparkles,
  Tag,
  Users,
  X,
} from 'lucide-react';
import { api, CATEGORIES, type GameCardItem, type UserPublic } from '../api';
import { GameCard } from '../components/GameCard';

interface ExplorePageProps {
  user: UserPublic | null;
  searchQuery: string;
  activeTag: string;
  refreshKey: number;
  onClearTag: () => void;
  onOpenGame: (slug: string) => void;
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

export function ExplorePage({
  user,
  searchQuery,
  activeTag,
  refreshKey,
  onClearTag,
  onOpenGame,
  onOpenAuthor,
  onOpenUpload,
  onOpenAuth,
}: ExplorePageProps) {
  const [sort, setSort] = useState<string>('trending');
  const [kind, setKind] = useState<string>('all');
  const [category, setCategory] = useState<string>('all');
  const [followingOnly, setFollowingOnly] = useState(false);
  const [games, setGames] = useState<GameCardItem[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);

    const timer = setTimeout(() => {
      api
        .listGames({
          q: searchQuery.trim() || undefined,
          kind,
          category,
          tag: activeTag || undefined,
          sort,
          following: followingOnly ? true : undefined,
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
  }, [searchQuery, kind, category, activeTag, sort, followingOnly, refreshKey, retry]);

  const spotlight =
    !loading && !error && !searchQuery && !activeTag && kind === 'all' && category === 'all' && !followingOnly
      ? games[0]
      : null;

  return (
    <main className="mx-auto max-w-7xl px-4 pb-16 pt-6 sm:px-6">
      {/* Compact Arcade Hero */}
      <section className="relative overflow-hidden rounded-3xl border border-violet-400/20 bg-gradient-to-br from-[#171433] via-[#131227] to-[#1A1228] p-6 sm:p-8">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -right-24 -top-24 h-72 w-72 rounded-full bg-violet-600/20 blur-3xl"
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -bottom-24 left-1/3 h-64 w-64 rounded-full bg-rose-500/15 blur-3xl"
        />

        <div className="relative grid items-center gap-6 lg:grid-cols-12">
          <div className="min-w-0 lg:col-span-7">
            <span className="inline-flex items-center gap-1.5 rounded-full border border-violet-400/30 bg-violet-500/15 px-3 py-1 text-xs font-semibold text-violet-200">
              <Sparkles className="h-3.5 w-3.5 text-rose-400" aria-hidden="true" />
              社区共建 · 打开浏览器即刻开玩
            </span>
            <h1 className="mt-3 font-heading text-3xl font-bold tracking-tight text-white sm:text-4xl">
              上传你的 Web 游戏，与同好一起玩出火花
            </h1>
            <p className="mt-2.5 max-w-xl text-sm leading-6 text-slate-300">
              无论是一个精巧的单文件 HTML 小游戏，还是 Three.js / Canvas / Godot / Unity WebGL
              打包的完整 ZIP 工程，拖入即可生成独立沙盒试玩页，收获点赞、评论与关注。
            </p>
            <div className="mt-5 flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={() => (user ? onOpenUpload() : onOpenAuth('register'))}
                className="inline-flex h-11 cursor-pointer items-center gap-2 rounded-xl bg-gradient-to-r from-violet-600 to-rose-500 px-5 text-sm font-semibold text-white shadow-lg shadow-violet-700/30 transition hover:brightness-110 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-400"
              >
                <Plus className="h-4 w-4" aria-hidden="true" />
                {user ? '上传我的作品' : '免费注册并上传'}
              </button>
              {spotlight && (
                <button
                  type="button"
                  onClick={() => onOpenGame(spotlight.slug)}
                  className="inline-flex h-11 cursor-pointer items-center gap-2 rounded-xl border border-violet-300/25 bg-white/5 px-5 text-sm font-semibold text-slate-100 transition hover:border-violet-300/50 hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-400"
                >
                  <Play className="h-4 w-4 fill-current text-rose-400" aria-hidden="true" />
                  立即试玩：{spotlight.title}
                </button>
              )}
            </div>
          </div>

          <div className="hidden grid-cols-3 gap-3 sm:grid lg:col-span-5">
            <div className="rounded-2xl border border-violet-300/15 bg-[#0F0E22]/75 p-4 backdrop-blur">
              <FileCode2 className="h-5 w-5 text-emerald-400" aria-hidden="true" />
              <div className="mt-2 font-heading text-sm font-semibold text-slate-100">单 HTML</div>
              <p className="mt-0.5 text-xs text-slate-400">单文件零依赖即传即玩</p>
            </div>
            <div className="rounded-2xl border border-violet-300/15 bg-[#0F0E22]/75 p-4 backdrop-blur">
              <FolderArchive className="h-5 w-5 text-amber-400" aria-hidden="true" />
              <div className="mt-2 font-heading text-sm font-semibold text-slate-100">ZIP 工程</div>
              <p className="mt-0.5 text-xs text-slate-400">完整多资源 / WebGL</p>
            </div>
            <div className="rounded-2xl border border-violet-300/15 bg-[#0F0E22]/75 p-4 backdrop-blur">
              <Users className="h-5 w-5 text-rose-400" aria-hidden="true" />
              <div className="mt-2 font-heading text-sm font-semibold text-slate-100">创作者社交</div>
              <p className="mt-0.5 text-xs text-slate-400">点赞评论关注互动</p>
            </div>
          </div>
        </div>
      </section>

      {/* Filter & Sort Bar */}
      <section aria-label="作品筛选" className="mt-7 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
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

          <div className="flex flex-wrap items-center gap-2">
            {[
              { id: 'all', label: '全部格式' },
              { id: 'single_html', label: '单 HTML' },
              { id: 'zip_bundle', label: 'ZIP 工程' },
            ].map((k) => (
              <button
                key={k.id}
                type="button"
                aria-pressed={kind === k.id}
                onClick={() => setKind(k.id)}
                className={`h-9 cursor-pointer rounded-xl border px-3 text-xs font-medium transition ${
                  kind === k.id
                    ? 'border-violet-400/70 bg-violet-500/20 text-violet-100'
                    : 'border-violet-300/15 bg-[#141326] text-slate-400 hover:text-slate-100'
                }`}
              >
                {k.label}
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {CATEGORIES.map((c) => (
            <button
              key={c.id}
              type="button"
              aria-pressed={category === c.id}
              onClick={() => setCategory(c.id)}
              className={`h-8 cursor-pointer rounded-full px-3.5 text-xs font-medium transition ${
                category === c.id
                  ? 'bg-slate-100 text-[#0B0B19] font-semibold'
                  : 'border border-violet-300/14 bg-[#141326] text-slate-300 hover:border-violet-300/35 hover:text-white'
              }`}
            >
              {c.label}
            </button>
          ))}

          {activeTag && (
            <button
              type="button"
              onClick={onClearTag}
              className="inline-flex h-8 cursor-pointer items-center gap-1 rounded-full border border-rose-400/40 bg-rose-500/15 px-3 text-xs font-medium text-rose-200 hover:bg-rose-500/25"
            >
              <Tag className="h-3 w-3" aria-hidden="true" />#{activeTag}
              <X className="h-3 w-3" aria-hidden="true" />
            </button>
          )}

          {!loading && !error && <span role="status" className="ml-auto text-xs text-slate-400 font-mono-num">共 {total} 款作品</span>}
        </div>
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
                : '换个关键词试试，或者成为第一个上传该分类作品的创作者！'}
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
