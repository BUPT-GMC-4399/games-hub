import { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  Check,
  FileCode2,
  FolderArchive,
  Heart,
  Maximize2,
  MessageCircle,
  Pencil,
  Play,
  RotateCcw,
  Send,
  Share2,
  Trash2,
  UserCheck,
  UserPlus,
} from 'lucide-react';
import {
  api,
  categoryLabel,
  formatBytes,
  formatRelativeTime,
  type CommentItem,
  type GameDetail,
  type UserPublic,
} from '../api';
import { Avatar } from '../components/Navbar';

interface PlayPageProps {
  slug: string;
  user: UserPublic | null;
  onNavigate: (path: string) => void;
  onSelectTag: (tag: string) => void;
  onOpenAuth: (mode: 'login' | 'register') => void;
  onEditGame: (game: GameDetail) => void;
  refreshKey: number;
}

export function PlayPage({
  slug,
  user,
  onNavigate,
  onSelectTag,
  onOpenAuth,
  onEditGame,
  refreshKey,
}: PlayPageProps) {
  const [game, setGame] = useState<GameDetail | null>(null);
  const [comments, setComments] = useState<CommentItem[]>([]);
  const [commentBody, setCommentBody] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [iframeKey, setIframeKey] = useState(0);
  const [theater, setTheater] = useState(false);
  const [copied, setCopied] = useState(false);
  const [posting, setPosting] = useState(false);
  const [commentError, setCommentError] = useState<string | null>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const countedSlugRef = useRef<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    Promise.all([api.getGame(slug), api.listComments(slug)])
      .then(([detail, list]) => {
        if (cancelled) return;
        setGame(detail);
        setComments(list);
        if (countedSlugRef.current !== slug) {
          countedSlugRef.current = slug;
          api
            .recordPlay(slug)
            .then(({ play_count }) => {
              if (!cancelled) {
                setGame((prev) => (prev ? { ...prev, play_count } : prev));
              }
            })
            .catch(() => {});
        }
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : '加载游戏失败');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [slug, refreshKey]);

  async function handleLike() {
    if (!game) return;
    if (!user) {
      onOpenAuth('login');
      return;
    }
    try {
      const res = await api.toggleLike(game.slug);
      setGame({ ...game, liked_by_me: res.liked, like_count: res.like_count });
    } catch {
      // ignore transient error
    }
  }

  async function handleFollow() {
    if (!game) return;
    if (!user) {
      onOpenAuth('login');
      return;
    }
    try {
      const res = await api.toggleFollow(game.author_username);
      setGame({
        ...game,
        author_followed_by_me: res.following,
        author_follower_count: res.follower_count,
      });
    } catch {
      // ignore
    }
  }

  async function handleComment(e: React.FormEvent) {
    e.preventDefault();
    if (!game || !commentBody.trim()) return;
    if (!user) {
      onOpenAuth('login');
      return;
    }
    setPosting(true);
    setCommentError(null);
    try {
      const created = await api.createComment(game.slug, commentBody.trim());
      setComments((prev) => [created, ...prev]);
      setGame({ ...game, comment_count: game.comment_count + 1 });
      setCommentBody('');
    } catch (err) {
      setCommentError(err instanceof Error ? err.message : '评论发送失败');
    } finally {
      setPosting(false);
    }
  }

  async function handleDeleteComment(id: string) {
    if (!game) return;
    await api.deleteComment(id);
    setComments((prev) => prev.filter((c) => c.id !== id));
    setGame({ ...game, comment_count: Math.max(0, game.comment_count - 1) });
  }

  async function handleDeleteGame() {
    if (!game) return;
    if (!window.confirm(`确定永久删除作品「${game.title}」吗？此操作不可撤销。`)) return;
    await api.deleteGame(game.slug);
    onNavigate('/');
  }

  function handleFullscreen() {
    if (!stageRef.current) return;
    if (document.fullscreenElement) {
      document.exitFullscreen().catch(() => {});
    } else {
      stageRef.current.requestFullscreen().catch(() => {});
    }
  }

  function handleShare() {
    navigator.clipboard
      ?.writeText(window.location.href)
      .then(() => {
        setCopied(true);
        setTimeout(() => setCopied(false), 1800);
      })
      .catch(() => {});
  }

  if (loading) {
    return (
      <main className="mx-auto max-w-6xl px-4 py-8 sm:px-6">
        <div className="aspect-video w-full animate-pulse rounded-2xl bg-[#151428]" />
      </main>
    );
  }

  if (error || !game) {
    return (
      <main className="mx-auto max-w-3xl px-4 py-16 text-center">
        <p className="text-rose-300">{error || '未找到该游戏作品'}</p>
        <button
          type="button"
          onClick={() => onNavigate('/')}
          className="mt-4 inline-flex h-10 cursor-pointer items-center gap-2 rounded-xl bg-violet-600 px-4 text-sm font-semibold text-white"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          返回游戏广场
        </button>
      </main>
    );
  }

  const isOwner = user?.id === game.author_id;
  const isSingle = game.kind === 'single_html';

  return (
    <main className={`mx-auto px-4 pb-16 pt-5 sm:px-6 ${theater ? 'max-w-[1440px]' : 'max-w-6xl'}`}>
      <div className="mb-3 flex items-center justify-between gap-3">
        <button
          type="button"
          onClick={() => onNavigate('/')}
          className="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-xl border border-violet-300/15 bg-[#141326] px-3 text-xs font-medium text-slate-300 transition hover:border-violet-400/40 hover:text-white"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          返回广场
        </button>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setIframeKey((k) => k + 1)}
            className="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-xl border border-violet-300/15 bg-[#141326] px-3 text-xs font-medium text-slate-200 transition hover:border-violet-400/45"
          >
            <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
            重开
          </button>
          <button
            type="button"
            onClick={() => setTheater((t) => !t)}
            className="hidden h-9 cursor-pointer items-center gap-1.5 rounded-xl border border-violet-300/15 bg-[#141326] px-3 text-xs font-medium text-slate-200 transition hover:border-violet-400/45 lg:inline-flex"
          >
            {theater ? '标准视图' : '影院宽屏'}
          </button>
          <button
            type="button"
            onClick={handleFullscreen}
            className="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-xl bg-violet-600 px-3.5 text-xs font-semibold text-white transition hover:bg-violet-500"
          >
            <Maximize2 className="h-3.5 w-3.5" aria-hidden="true" />
            全屏游玩
          </button>
        </div>
      </div>

      {/* Sandboxed Play Stage */}
      <div
        ref={stageRef}
        className="relative overflow-hidden rounded-2xl border border-violet-400/25 bg-black shadow-2xl shadow-violet-950/50"
      >
        <iframe
          key={`${game.id}-${iframeKey}`}
          src={game.play_url}
          title={game.title}
          sandbox="allow-scripts allow-pointer-lock allow-forms allow-downloads"
          allow="fullscreen; gamepad"
          className={`block w-full border-0 bg-black ${
            theater ? 'h-[78vh]' : 'aspect-video min-h-[380px] max-h-[74vh]'
          }`}
        />
      </div>

      {/* Title, Actions, Creator & Comments */}
      <div className="mt-6 grid gap-6 lg:grid-cols-12">
        <div className="space-y-6 lg:col-span-8">
          <div className="rounded-2xl border border-violet-300/14 bg-[#151428] p-5">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <span
                    className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                      isSingle
                        ? 'border border-emerald-400/35 bg-emerald-500/15 text-emerald-200'
                        : 'border border-amber-400/35 bg-amber-500/15 text-amber-200'
                    }`}
                  >
                    {isSingle ? (
                      <FileCode2 className="h-3 w-3" aria-hidden="true" />
                    ) : (
                      <FolderArchive className="h-3 w-3" aria-hidden="true" />
                    )}
                    {isSingle ? '单 HTML' : 'ZIP 工程'} · {formatBytes(game.file_size_bytes)}
                  </span>
                  <span className="rounded-full border border-violet-300/20 bg-violet-500/12 px-2.5 py-0.5 text-[11px] font-medium text-violet-200">
                    {categoryLabel(game.category)}
                  </span>
                  <span className="text-xs text-slate-400">
                    更新于 {formatRelativeTime(game.updated_at)}
                  </span>
                </div>
                <h1 className="mt-2.5 font-heading text-2xl font-bold text-white">{game.title}</h1>
                {game.summary && <p className="mt-1.5 text-sm text-slate-300">{game.summary}</p>}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={handleLike}
                  className={`inline-flex h-10 cursor-pointer items-center gap-1.5 rounded-xl border px-3.5 text-sm font-semibold transition font-mono-num ${
                    game.liked_by_me
                      ? 'border-rose-400/50 bg-rose-500/20 text-rose-200'
                      : 'border-violet-300/18 bg-[#1D1B36] text-slate-200 hover:border-rose-400/45'
                  }`}
                >
                  <Heart
                    className={`h-4 w-4 ${game.liked_by_me ? 'fill-current text-rose-400' : 'text-rose-400'}`}
                    aria-hidden="true"
                  />
                  {game.like_count}
                </button>

                <span className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-violet-300/14 bg-[#101022] px-3.5 text-sm text-slate-300 font-mono-num">
                  <Play className="h-4 w-4 text-violet-300" aria-hidden="true" />
                  {game.play_count}
                </span>

                <button
                  type="button"
                  onClick={handleShare}
                  className="inline-flex h-10 cursor-pointer items-center gap-1.5 rounded-xl border border-violet-300/18 bg-[#1D1B36] px-3.5 text-xs font-medium text-slate-200 transition hover:border-violet-400/50"
                >
                  {copied ? (
                    <>
                      <Check className="h-4 w-4 text-emerald-400" aria-hidden="true" />
                      已复制链接
                    </>
                  ) : (
                    <>
                      <Share2 className="h-4 w-4" aria-hidden="true" />
                      分享
                    </>
                  )}
                </button>

                {isOwner && (
                  <>
                    <button
                      type="button"
                      onClick={() => onEditGame(game)}
                      className="inline-flex h-10 cursor-pointer items-center gap-1.5 rounded-xl border border-violet-400/35 bg-violet-500/15 px-3 text-xs font-medium text-violet-100 hover:bg-violet-500/25"
                    >
                      <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                      编辑
                    </button>
                    <button
                      type="button"
                      onClick={handleDeleteGame}
                      aria-label="删除作品"
                      className="inline-flex h-10 w-10 cursor-pointer items-center justify-center rounded-xl border border-rose-500/30 bg-rose-500/10 text-rose-300 hover:bg-rose-500/20"
                    >
                      <Trash2 className="h-4 w-4" aria-hidden="true" />
                    </button>
                  </>
                )}
              </div>
            </div>

            {game.description && (
              <div className="mt-4 whitespace-pre-wrap border-t border-violet-300/12 pt-4 text-sm leading-6 text-slate-300">
                {game.description}
              </div>
            )}

            {game.tags.length > 0 && (
              <div className="mt-4 flex flex-wrap gap-2">
                {game.tags.map((t) => (
                  <button
                    key={t}
                    type="button"
                    onClick={() => onSelectTag(t)}
                    className="cursor-pointer rounded-full border border-violet-300/16 bg-[#0F0F22] px-3 py-1 text-xs text-violet-200 transition hover:border-violet-400/55"
                  >
                    #{t}
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Comments */}
          <section className="rounded-2xl border border-violet-300/14 bg-[#151428] p-5">
            <h2 className="flex items-center gap-2 font-heading text-base font-semibold text-slate-100">
              <MessageCircle className="h-4 w-4 text-violet-300" aria-hidden="true" />
              社区评论
              <span className="text-xs font-normal text-slate-400 font-mono-num">
                ({comments.length})
              </span>
            </h2>

            <form onSubmit={handleComment} className="mt-4 flex gap-2.5">
              <input
                type="text"
                maxLength={1000}
                value={commentBody}
                onChange={(e) => setCommentBody(e.target.value)}
                onFocus={() => {
                  if (!user) onOpenAuth('login');
                }}
                placeholder={user ? '写下你的试玩反馈、最高分或改进建议...' : '登录后即可发表评论...'}
                className="h-11 flex-1 rounded-xl border border-violet-300/15 bg-[#0D0D1D] px-3.5 text-sm text-slate-100 placeholder:text-slate-500 focus:border-violet-400 focus:outline-none focus:ring-2 focus:ring-violet-500/30"
              />
              <button
                type="submit"
                disabled={posting || !commentBody.trim()}
                className="inline-flex h-11 cursor-pointer items-center gap-1.5 rounded-xl bg-violet-600 px-4 text-sm font-semibold text-white transition hover:bg-violet-500 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <Send className="h-4 w-4" aria-hidden="true" />
                发送
              </button>
            </form>

            {commentError && (
              <p role="alert" className="mt-2 text-xs text-rose-300">
                {commentError}
              </p>
            )}

            <div className="mt-5 space-y-3">
              {comments.length === 0 ? (
                <p className="py-6 text-center text-xs text-slate-500">
                  还没有评论，来发表第一条试玩感想吧！
                </p>
              ) : (
                comments.map((c) => (
                  <div
                    key={c.id}
                    className="flex gap-3 rounded-xl border border-violet-300/10 bg-[#101022] p-3.5"
                  >
                    <button
                      type="button"
                      onClick={() => onNavigate(`/u/${c.username}`)}
                      className="cursor-pointer self-start"
                    >
                      <Avatar name={c.display_name} hue={c.avatar_hue} size="sm" />
                    </button>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => onNavigate(`/u/${c.username}`)}
                            className="cursor-pointer text-xs font-semibold text-slate-100 hover:text-violet-300"
                          >
                            {c.display_name}
                          </button>
                          {c.user_id === game.author_id && (
                            <span className="rounded bg-violet-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-violet-200">
                              作者
                            </span>
                          )}
                          <span className="text-[11px] text-slate-500">
                            {formatRelativeTime(c.created_at)}
                          </span>
                        </div>
                        {(user?.id === c.user_id || isOwner) && (
                          <button
                            type="button"
                            onClick={() => handleDeleteComment(c.id)}
                            aria-label="删除评论"
                            className="cursor-pointer text-slate-500 transition hover:text-rose-400"
                          >
                            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                        )}
                      </div>
                      <p className="mt-1 whitespace-pre-wrap break-words text-sm text-slate-300">
                        {c.body}
                      </p>
                    </div>
                  </div>
                ))
              )}
            </div>
          </section>
        </div>

        {/* Creator Sidebar */}
        <aside className="space-y-4 lg:col-span-4">
          <div className="rounded-2xl border border-violet-300/14 bg-[#151428] p-5">
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={() => onNavigate(`/u/${game.author_username}`)}
                className="cursor-pointer"
              >
                <Avatar name={game.author_display_name} hue={game.author_avatar_hue} size="md" />
              </button>
              <div className="min-w-0 flex-1">
                <button
                  type="button"
                  onClick={() => onNavigate(`/u/${game.author_username}`)}
                  className="block truncate cursor-pointer font-heading text-base font-semibold text-slate-100 hover:text-violet-300"
                >
                  {game.author_display_name}
                </button>
                <p className="truncate text-xs text-slate-400">
                  @{game.author_username} ·{' '}
                  <span className="font-mono-num">{game.author_follower_count}</span> 位关注者
                </p>
              </div>
            </div>

            {game.author_bio && (
              <p className="mt-3 text-xs leading-5 text-slate-300">{game.author_bio}</p>
            )}

            <div className="mt-4 flex gap-2">
              {!isOwner && (
                <button
                  type="button"
                  onClick={handleFollow}
                  className={`inline-flex h-10 flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-xl text-xs font-semibold transition ${
                    game.author_followed_by_me
                      ? 'border border-violet-300/25 bg-[#1D1B36] text-slate-200 hover:border-rose-400/50'
                      : 'bg-gradient-to-r from-violet-600 to-rose-500 text-white hover:brightness-110'
                  }`}
                >
                  {game.author_followed_by_me ? (
                    <>
                      <UserCheck className="h-4 w-4" aria-hidden="true" />
                      已关注
                    </>
                  ) : (
                    <>
                      <UserPlus className="h-4 w-4" aria-hidden="true" />
                      关注作者
                    </>
                  )}
                </button>
              )}
              <button
                type="button"
                onClick={() => onNavigate(`/u/${game.author_username}`)}
                className="inline-flex h-10 flex-1 cursor-pointer items-center justify-center rounded-xl border border-violet-300/18 bg-[#101022] text-xs font-medium text-slate-200 transition hover:border-violet-400/50"
              >
                查看主页
              </button>
            </div>
          </div>

          <div className="rounded-2xl border border-violet-300/12 bg-[#121124] p-4 text-xs leading-5 text-slate-400">
            <div className="font-semibold text-slate-200">沙盒安全提示</div>
            <p className="mt-1">
              所有作品均运行在隔离沙盒 iframe 中，无法读取你的账号登录态。点击游戏画面即可聚焦键盘输入，按
              <span className="mx-1 rounded bg-white/10 px-1.5 py-0.5 text-slate-200">全屏游玩</span>
              体验更佳。
            </p>
          </div>
        </aside>
      </div>
    </main>
  );
}
