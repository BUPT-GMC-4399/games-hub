import { Download, FileCode2, FolderArchive, Heart, MessageCircle, Play } from 'lucide-react';
import { avatarUrl, type GameCardItem } from '../api';
import { Avatar } from './Navbar';

interface GameCardProps {
  game: GameCardItem;
  onOpenGame: (game: GameCardItem) => void;
  onOpenAuthor: (username: string) => void;
}

function hashHue(seed: string): number {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h) % 360;
}

function GeneratedCover({ title, slug, kind }: { title: string; slug: string; kind: string }) {
  const hueA = hashHue(slug);
  const hueB = (hueA + 52) % 360;
  const initials = title.trim().slice(0, 2).toUpperCase();
  return (
    <div
      className="relative flex h-full w-full items-center justify-center overflow-hidden"
      style={{
        background: `radial-gradient(circle at 25% 20%, hsla(${hueA}, 85%, 56%, 0.45), transparent 55%),
          radial-gradient(circle at 82% 85%, hsla(${hueB}, 85%, 52%, 0.4), transparent 55%),
          linear-gradient(135deg, #121026 0%, #1C1838 100%)`,
      }}
    >
      <svg
        aria-hidden="true"
        viewBox="0 0 320 200"
        className="pointer-events-none absolute inset-0 h-full w-full opacity-25"
      >
        <defs>
          <pattern id={`grid-${slug}`} width="24" height="24" patternUnits="userSpaceOnUse">
            <path d="M 24 0 L 0 0 0 24" fill="none" stroke="white" strokeWidth="0.6" />
          </pattern>
        </defs>
        <rect width="320" height="200" fill={`url(#grid-${slug})`} />
        <circle cx="264" cy="42" r="46" fill={`hsla(${hueB}, 90%, 60%, 0.25)`} />
        <circle cx="52" cy="166" r="34" fill={`hsla(${hueA}, 90%, 62%, 0.22)`} />
      </svg>
      <div className="relative z-10 flex flex-col items-center gap-2 px-4 text-center">
        <span className="font-heading text-3xl font-bold tracking-wider text-white/90 drop-shadow">
          {initials}
        </span>
        <span className="rounded-full border border-white/15 bg-black/30 px-2.5 py-0.5 text-[11px] font-medium text-slate-200 backdrop-blur">
          {kind === 'windows_exe' ? 'Windows EXE' : kind === 'single_html' ? 'Single HTML' : 'Web Bundle'}
        </span>
      </div>
    </div>
  );
}

export function GameCard({ game, onOpenGame, onOpenAuthor }: GameCardProps) {
  const native = game.kind === 'windows_exe';
  const isSingle = game.kind === 'single_html';
  return (
    <article className="group relative flex flex-col overflow-hidden rounded-2xl border border-violet-300/14 bg-[#17162C] transition duration-200 hover:-translate-y-0.5 hover:border-violet-400/45 hover:bg-[#1D1B36] hover:shadow-xl hover:shadow-violet-950/50">
      <button
        type="button"
        onClick={() => onOpenGame(game)}
        className="relative aspect-[16/10] w-full cursor-pointer overflow-hidden bg-[#111022] text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-violet-400"
        aria-label={`${native ? "查看下载" : "开始试玩"} ${game.title}`}
      >
        {game.cover_url ? (
          <img
            src={game.cover_url}
            alt={game.title}
            loading="lazy"
            className="h-full w-full object-cover transition duration-300 group-hover:scale-[1.04]"
          />
        ) : (
          <GeneratedCover title={game.title} slug={game.slug} kind={game.kind} />
        )}

        <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-[#0B0B19]/85 via-transparent to-transparent opacity-80 transition group-hover:opacity-95" />

        <div className="absolute inset-x-3 top-3 flex flex-wrap items-center gap-1.5">
          <span
            className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-semibold backdrop-blur-md ${
              isSingle
                ? 'border border-emerald-400/35 bg-emerald-500/20 text-emerald-200'
                : 'border border-amber-400/35 bg-amber-500/20 text-amber-200'
            }`}
          >
            {native ? <Download size={13} /> : isSingle ? (
              <FileCode2 className="h-3 w-3" aria-hidden="true" />
            ) : (
              <FolderArchive className="h-3 w-3" aria-hidden="true" />
            )}
            {native ? 'Windows EXE' : isSingle ? '单 HTML' : 'ZIP 工程'}
            {!native && game.windows_entry_file && <><Download size={13} /> Windows</>}
          </span>
          {game.has_android && <span className="inline-flex items-center gap-1 rounded-full border border-emerald-300/35 bg-black/60 px-2 py-0.5 text-[11px] font-semibold text-emerald-200">
            <Download size={13} aria-hidden /> Android
          </span>}
          {game.space_tags?.includes('restricted') && (
            <span className="rounded-full border border-amber-400/45 bg-amber-500/25 px-2 py-0.5 text-[11px] font-semibold text-amber-100 backdrop-blur-md">
              Restricted
            </span>
          )}
          {game.space_tags?.includes('nsfw') && (
            <span className="rounded-full border border-rose-400/45 bg-rose-600/30 px-2 py-0.5 text-[11px] font-semibold text-rose-100 backdrop-blur-md">
              NSFW
            </span>
          )}
        </div>

        <span className="pointer-events-none absolute bottom-3 right-3 inline-flex h-9 w-9 items-center justify-center rounded-full bg-rose-500 text-white opacity-0 shadow-lg shadow-rose-600/40 transition duration-200 group-hover:opacity-100">
          {native ? <Download className="size-4" aria-hidden /> : <Play className="ml-0.5 h-4 w-4 fill-current" aria-hidden="true" />}
        </span>
      </button>

      <div className="flex flex-1 flex-col gap-3 p-4">
        <button
          type="button"
          onClick={() => onOpenGame(game)}
          className="cursor-pointer text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-400 rounded"
        >
          <h3 className="line-clamp-1 font-heading text-base font-semibold text-slate-50 transition-colors group-hover:text-violet-200">
            {game.title}
          </h3>
          <p className="mt-1 line-clamp-2 min-h-[2.5rem] text-xs leading-5 text-slate-400">
            {game.summary || '点击立即在浏览器中试玩这款网页作品。'}
          </p>
        </button>

        {game.tags.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {game.tags.map((tag) => (
              <span key={tag} className="max-w-full wrap-anywhere rounded-full border border-violet-300/16 bg-violet-500/10 px-2.5 py-0.5 text-xs text-violet-200">
                #{tag}
              </span>
            ))}
          </div>
        )}

        <div className="mt-auto flex items-center justify-between gap-2 border-t border-violet-300/10 pt-3">
          <button
            type="button"
            onClick={() => onOpenAuthor(game.author_username)}
            className="flex min-w-0 cursor-pointer items-center gap-2 rounded-lg pr-1 text-left transition hover:text-violet-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-400"
          >
            <Avatar name={game.author_display_name} hue={game.author_avatar_hue} src={avatarUrl(game.author_id, game.author_avatar_version)} size="xs" />
            <span className="truncate text-xs font-medium text-slate-300">
              {game.author_display_name}
            </span>
          </button>

          <div className="flex shrink-0 items-center gap-3 text-xs text-slate-400 font-mono-num">
            {!native && <span className="inline-flex items-center gap-1" title="游玩次数">
              <Play className="h-3.5 w-3.5 text-violet-300/80" aria-hidden="true" />
              {game.play_count}
            </span>}
            <span
              className={`inline-flex items-center gap-1 ${game.liked_by_me ? 'text-rose-400' : ''}`}
              title="点赞数"
            >
              <Heart
                className={`h-3.5 w-3.5 ${game.liked_by_me ? 'fill-current' : 'text-rose-400/80'}`}
                aria-hidden="true"
              />
              {game.like_count}
            </span>
            <span className="inline-flex items-center gap-1" title="评论数">
              <MessageCircle className="h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
              {game.comment_count}
            </span>
          </div>
        </div>
      </div>
    </article>
  );
}
