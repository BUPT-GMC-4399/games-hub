import { useEffect, useState, type FormEvent } from 'react';
import { MessageCircle, Send, Trash2 } from 'lucide-react';
import { api, avatarUrl, formatRelativeTime, type CommentItem } from '../api';
import { Avatar } from './Navbar';

const COMMENT_LIMIT = 1000;

interface GameCommentsProps {
  slug: string;
  authorId: string;
  userId?: string;
  onOpenLogin: () => void;
  onNavigate: (path: string) => void;
}

export function GameComments({ slug, authorId, userId, onOpenLogin, onNavigate }: GameCommentsProps) {
  const [comments, setComments] = useState<CommentItem[] | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [body, setBody] = useState('');
  const [pending, setPending] = useState<'post' | 'delete' | null>(null);
  const [feedback, setFeedback] = useState<{ error: boolean; message: string } | null>(null);
  const trimmedBody = body.trim();
  const length = [...trimmedBody].length;
  const tooLong = length > COMMENT_LIMIT;
  const canPost = Boolean(userId && comments && !pending && length > 0 && !tooLong);

  useEffect(() => {
    let cancelled = false;
    api.listComments(slug)
      .then((list) => {
        if (!cancelled) setComments(list);
      })
      .catch(() => {
        if (!cancelled) setLoadFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [slug, loadAttempt]);

  async function postComment(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canPost) return;
    setPending('post');
    setFeedback(null);
    try {
      const comment = await api.createComment(slug, trimmedBody);
      setComments((current) => [comment, ...(current ?? [])]);
      setBody('');
      setFeedback({ error: false, message: '评论已发布' });
    } catch {
      setFeedback({ error: true, message: '评论发布失败，请重试。' });
    } finally {
      setPending(null);
    }
  }

  async function deleteComment(id: string) {
    if (pending) return;
    setPending('delete');
    setFeedback(null);
    try {
      await api.deleteComment(id);
      setComments((current) => current?.filter((comment) => comment.id !== id) ?? null);
      setFeedback({ error: false, message: '评论已删除' });
    } catch {
      setFeedback({ error: true, message: '评论删除失败，请重试。' });
    } finally {
      setPending(null);
    }
  }

  return (
    <section aria-labelledby="game-comments-title" className="rounded-2xl border border-violet-300/14 bg-[#151428] p-4 sm:p-5">
      <h2 id="game-comments-title" className="flex items-center gap-2 font-heading text-base font-semibold text-slate-100">
        <MessageCircle className="h-4 w-4 text-violet-300" aria-hidden="true" />
        社区评论
        {comments && <span className="font-mono-num text-xs font-normal text-slate-400">({comments.length})</span>}
      </h2>

      {userId ? (
        <form onSubmit={postComment} className="mt-4">
          <label htmlFor="game-comment-body" className="mb-2 block text-sm font-medium text-slate-200">写评论</label>
          <textarea
            id="game-comment-body"
            rows={3}
            value={body}
            readOnly={pending === 'post'}
            onChange={(event) => setBody(event.target.value)}
            aria-describedby="game-comment-length"
            aria-invalid={tooLong}
            className="block w-full resize-y rounded-xl border border-violet-300/20 bg-[#0D0D1D] px-3.5 py-2.5 text-base leading-6 text-slate-100 focus:border-violet-400 focus:outline-none focus:ring-2 focus:ring-violet-500/30"
          />
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
            <span id="game-comment-length" className={`text-sm ${tooLong ? 'text-rose-300' : 'text-slate-400'}`}>
              {tooLong ? `请将评论缩短到 ${COMMENT_LIMIT} 字以内` : `${length} / ${COMMENT_LIMIT} 字`}
            </span>
            <button
              type="submit"
              disabled={!canPost}
              className="inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-xl bg-violet-600 px-4 text-sm font-semibold text-white transition hover:bg-violet-500 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-violet-400 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Send className="h-4 w-4" aria-hidden="true" />
              {pending === 'post' ? '发布中…' : '发表评论'}
            </button>
          </div>
        </form>
      ) : (
        <button
          type="button"
          onClick={onOpenLogin}
          className="mt-4 min-h-11 cursor-pointer rounded-xl bg-violet-600 px-4 text-sm font-semibold text-white transition hover:bg-violet-500 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-violet-400"
        >
          登录后发表评论
        </button>
      )}

      {feedback && (
        <p role={feedback.error ? 'alert' : 'status'} className={`mt-2 text-sm ${feedback.error ? 'text-rose-300' : 'text-emerald-300'}`}>
          {feedback.message}
        </p>
      )}

      {loadFailed ? (
        <div className="mt-4 flex flex-wrap items-center gap-3 text-sm">
          <p role="alert" className="text-rose-300">评论加载失败。</p>
          <button
            type="button"
            onClick={() => {
              setLoadFailed(false);
              setLoadAttempt((current) => current + 1);
            }}
            className="min-h-11 cursor-pointer rounded-xl border border-violet-300/25 px-3 text-violet-200 hover:bg-violet-500/15 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-violet-400"
          >
            重新加载评论
          </button>
        </div>
      ) : comments === null ? (
        <p role="status" className="mt-5 text-sm text-slate-400">正在加载评论…</p>
      ) : comments.length === 0 ? (
        <p className="mt-5 text-sm text-slate-400">还没有评论，分享你的试玩感想吧。</p>
      ) : (
        <ul className="mt-5 space-y-3">
          {comments.map((comment) => (
            <li key={comment.id} className="rounded-xl border border-violet-300/10 bg-[#101022] px-3.5 pb-3.5 pt-2">
              <div className="flex flex-wrap items-center gap-x-3">
                <button
                  type="button"
                  onClick={() => onNavigate(`/u/${comment.username}`)}
                  className="inline-flex min-h-11 min-w-0 max-w-full cursor-pointer items-center gap-2 rounded-lg text-left text-sm font-semibold text-slate-100 hover:text-violet-300 focus-visible:outline-2 focus-visible:outline-violet-400"
                >
                  <Avatar name={comment.display_name} hue={comment.avatar_hue} src={avatarUrl(comment.user_id, comment.avatar_version)} />
                  <span className="[overflow-wrap:anywhere]">{comment.display_name}</span>
                </button>
                {comment.user_id === authorId && (
                  <span className="rounded bg-violet-500/20 px-1.5 py-0.5 text-xs font-semibold text-violet-200">
                    作者
                  </span>
                )}
                <time dateTime={comment.created_at} className="text-xs text-slate-400">
                  {formatRelativeTime(comment.created_at)}
                </time>
                {(userId === comment.user_id || userId === authorId) && (
                  <button
                    type="button"
                    onClick={() => deleteComment(comment.id)}
                    disabled={pending !== null}
                    aria-label="删除评论"
                    className="ml-auto inline-flex h-11 w-11 cursor-pointer items-center justify-center rounded-lg text-slate-400 transition hover:bg-rose-500/10 hover:text-rose-300 focus-visible:outline-2 focus-visible:outline-rose-400 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <Trash2 className="h-4 w-4" aria-hidden="true" />
                  </button>
                )}
              </div>
              <p className="mt-1 whitespace-pre-wrap text-sm leading-6 text-slate-200 [overflow-wrap:anywhere]">
                {comment.body}
              </p>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
