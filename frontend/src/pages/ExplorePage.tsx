import { useEffect, useState } from 'react';
import { Dices, Flame, Globe, Heart, Layers, Lock, Play, Plus, Search, Sparkles, Users } from 'lucide-react';
import { AI_SLOP_CATEGORY, api, type GameCardItem, type SpaceView, type UserPublic } from '../api';
import { GameCard } from '../components/GameCard';
import './explore.css';

interface ExplorePageProps {
  user: UserPublic | null;
  aiSlop: boolean;
  searchQuery: string;
  onSearchChange: (query: string) => void;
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

const SPACES = [
  { id: 'surface', label: '表空间', icon: Globe },
  { id: 'private', label: '里空间', icon: Lock },
  { id: 'all', label: '全部', icon: Layers },
] as const;

export function ExplorePage({
  user, aiSlop, searchQuery, onSearchChange, refreshKey, onOpenGame, onOpenAuthor, onOpenUpload, onOpenAuth,
}: ExplorePageProps) {
  const [sort, setSort] = useState(aiSlop ? 'newest' : 'trending');
  const [followingOnly, setFollowingOnly] = useState(false);
  const [space, setSpace] = useState<SpaceView>('surface');
  const [spaceTag, setSpaceTag] = useState('');
  const [games, setGames] = useState<GameCardItem[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const [page, setPage] = useState(0);
  const canAccessPrivate = Boolean(user?.can_access_private_space);
  const playable = games.filter(game => game.kind !== 'windows_exe');
  const query = searchQuery.trim();
  const [previousQuery, setPreviousQuery] = useState(query);
  if (previousQuery !== query) {
    setPreviousQuery(query);
    setPage(0);
  }

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError('');
    const timer = setTimeout(async () => {
      try {
        const response = await api.listGames({
          q: query || undefined,
          category: aiSlop ? AI_SLOP_CATEGORY : undefined,
          sort,
          following: followingOnly || undefined,
          space,
          space_tag: space === 'private' && spaceTag ? spaceTag : undefined,
          limit: 36,
          offset: page * 36,
        });
        if (cancelled) return;
        setGames(previous => page ? [...previous, ...response.items] : response.items);
        setTotal(response.total);
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : '加载失败');
      } finally {
        if (!cancelled) setLoading(false);
      }
    }, query && !page ? 180 : 0);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [query, aiSlop, sort, followingOnly, space, spaceTag, refreshKey, retry, page]);

  return (
    <main className="mx-auto max-w-7xl px-4 pb-16 pt-5 sm:px-6 sm:pt-8">
      {aiSlop ? (
        <section aria-labelledby="explore-title" className="hub-cover ai-banner">
          <div className="hub-eyebrow flex items-center gap-2 text-violet-200">
            <svg viewBox="0 0 17 5" width="51" height="15" fill="currentColor" className="text-rose-400" aria-hidden>
              {[0, 6, 12].map(x => <path key={x} transform={`translate(${x} 0)`} d="M0 1h1V0h1v1h1V0h1v1h1v2H4v1H3v1H2V4H1V3H0z" />)}
            </svg>
            AI PROTOTYPES
          </div>
          <h1 id="explore-title" className="mt-2 text-3xl font-bold tracking-tight text-white sm:text-4xl lg:text-[2.75rem]">
            AI-Slop
          </h1>
          <p className="mt-2 max-w-sm text-sm leading-6 text-slate-200 sm:text-base">
            由 AI 生成、迭代较少的游戏原型。<br />可提建议，不支持 Bug 反馈。
          </p>
          <div className="mt-5 flex flex-wrap gap-2.5">
            <button type="button" className="hub-btn hub-primary" onClick={onOpenUpload}><Plus size={18} aria-hidden />上传原型</button>
            {!!playable.length && !error && (
              <button type="button" disabled={loading} className="hub-btn border-white/25 bg-black/25 hover:bg-white/15"
                onClick={() => onOpenGame(playable[Math.floor(Math.random() * playable.length)])}>
                <Dices size={18} aria-hidden />随机试玩
              </button>
            )}
          </div>
        </section>
      ) : (
        <section aria-labelledby="explore-title" className="hub-cover home-banner rounded-3xl border border-violet-400/20 bg-gradient-to-br from-[#171433] via-[#131227] to-[#1A1228] p-5 sm:p-8 lg:p-10">
          <div aria-hidden className="pointer-events-none absolute -right-24 -top-24 size-72 rounded-full bg-violet-600/20 blur-3xl" />
          <div aria-hidden className="pointer-events-none absolute -bottom-24 left-1/3 size-64 rounded-full bg-rose-500/15 blur-3xl" />
          <div className="relative">
            <h1 id="explore-title" className="text-2xl font-bold leading-tight tracking-tight text-white min-[375px]:text-3xl sm:text-4xl xl:text-5xl">
              <span className="block">上传游戏，</span><span className="block text-violet-100">与同好一起碰撞火花</span>
            </h1>
            <button
              type="button"
              onClick={() => (user ? onOpenUpload() : onOpenAuth('register'))}
              className="mt-5 inline-flex h-11 cursor-pointer items-center gap-2 rounded-xl bg-gradient-to-r from-violet-700 to-rose-700 px-5 text-sm font-semibold text-white shadow-lg shadow-violet-700/30 transition hover:brightness-110 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-400"
            >
              <Plus className="h-4 w-4" aria-hidden />
              {user ? '上传我的作品' : '免费注册并上传'}
            </button>
          </div>
        </section>
      )}

      <div className="relative mt-5 sm:hidden">
        <Search className="absolute left-3 top-1/2 size-4 -translate-y-1/2 text-slate-400" aria-hidden />
        <input type="search" className="hub-input pl-10" aria-label="搜索游戏"
          placeholder={aiSlop ? '搜索 AI-Slop 作品' : '搜索游戏或作者'}
          value={searchQuery} onChange={e => onSearchChange(e.target.value)} />
      </div>

      {canAccessPrivate && (
        <section aria-label="表空间与里空间切换" className="hub-panel mt-5 flex flex-wrap items-center justify-between gap-2 p-1">
          <div className="flex flex-wrap gap-1">
            {SPACES.map(({ id, label, icon: Icon }) => (
              <button key={id} type="button" aria-pressed={space === id} className="hub-tab max-sm:px-2"
                onClick={() => { setPage(0); setSpace(id); setSpaceTag(''); }}>
                <Icon size={16} aria-hidden />{label}
              </button>
            ))}
          </div>
          {space === 'private' && (
            <div className="flex flex-wrap gap-1">
              {[['', '全部里空间'], ['restricted', 'Restricted'], ['nsfw', 'NSFW']].map(([id, label]) => (
                <button key={id} type="button" className="hub-tab max-sm:px-2" aria-pressed={spaceTag === id}
                  onClick={() => { setPage(0); setSpaceTag(id); }}>{label}</button>
              ))}
            </div>
          )}
        </section>
      )}

      <section aria-label="作品排序与关注" className="mt-5 flex flex-wrap items-center justify-between gap-2 sm:mt-7">
        <div className="grid w-full grid-cols-5 gap-1 sm:flex sm:w-auto">
          {SORTS.map(({ id, label, icon: Icon }) => (
            <button key={id} type="button" aria-pressed={!followingOnly && sort === id}
              onClick={() => { setPage(0); setFollowingOnly(false); setSort(id); }}
              className="hub-tab max-sm:flex-col max-sm:gap-1 max-sm:px-0 max-sm:text-xs">
              <Icon size={16} aria-hidden />{label}
            </button>
          ))}
          <button type="button" aria-pressed={followingOnly}
            onClick={() => {
              if (!user) return onOpenAuth('login');
              setPage(0);
              setFollowingOnly(true);
            }}
            className="hub-tab max-sm:flex-col max-sm:gap-1 max-sm:px-0 max-sm:text-xs">
            <Users size={16} aria-hidden />我的关注
          </button>
        </div>
        {!loading && !error && <span role="status" className="ml-auto text-sm text-slate-400">共 {total} 款作品</span>}
      </section>

      <section className="mt-4" aria-label="游戏作品">
        {loading && !page ? (
          <div role="status" className="game-grid">
            <span className="sr-only">正在加载作品…</span>
            {Array.from({ length: 8 }, (_, i) => <div key={i} aria-hidden className="hub-panel h-72 animate-pulse" />)}
          </div>
        ) : games.length > 0 && (!error || page > 0) ? (
          <div className="game-grid">
            {games.map(game => <GameCard key={game.id} game={game} onOpenGame={onOpenGame} onOpenAuthor={onOpenAuthor} />)}
          </div>
        ) : !error && (
          <div className="hub-panel border-dashed px-6 py-14 text-center">
            <Sparkles className="mx-auto size-8 text-violet-300" aria-hidden />
            <h2 className="mt-3 text-lg font-semibold text-white">
              {query ? '没有找到匹配的游戏' : followingOnly ? '你关注的创作者还没有在这里发布作品' : '这里还没有作品'}
            </h2>
            {query ? (
              <button className="hub-btn mt-4" type="button" onClick={() => onSearchChange('')}>清除搜索</button>
            ) : (
              <button className="hub-btn hub-primary mt-4" type="button" onClick={onOpenUpload}><Plus size={16} aria-hidden />上传作品</button>
            )}
          </div>
        )}
        {error ? (
          <div className="hub-panel mt-4 p-5 text-center">
            <p role="alert" className="text-rose-200">{error}</p>
            <button type="button" className="hub-btn mt-4" onClick={() => setRetry(n => n + 1)}>重试</button>
          </div>
        ) : total > games.length && !!games.length && (
          <div className="mt-6 text-center">
            <button type="button" className="hub-btn" disabled={loading} onClick={() => setPage(n => n + 1)}>
              {loading ? '加载中…' : '加载更多'}
            </button>
          </div>
        )}
      </section>
    </main>
  );
}
