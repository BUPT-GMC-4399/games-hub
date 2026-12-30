import { useId } from 'react';
import { Download, Heart, MessageCircle, Play } from 'lucide-react';
import { AI_SLOP_CATEGORY, avatarUrl, type GameCardItem } from '../api';
import { Avatar } from './Navbar';

interface GameCardProps {
  game: GameCardItem;
  onOpenGame: (game: GameCardItem) => void;
  onOpenAuthor: (username: string) => void;
}

const palettes = [
  ['#33194e', '#ca517c', '#ffde99'], ['#381249', '#ef476f', '#ffcf7d'],
  ['#111847', '#4350b1', '#94f6fd'], ['#1c3157', '#208690', '#ffe1a3'],
  ['#27204f', '#7952d6', '#ffb8b1'], ['#062d42', '#149786', '#ecf4a7'],
];

// Stable, locally drawn artwork for games without an uploaded cover.
export function GeneratedCover({ slug }: { slug: string }) {
  const id = useId();
  let hash = 2166136261;
  for (let i = 0; i < slug.length; i++) hash = Math.imul(hash ^ slug.charCodeAt(i), 16777619);
  const seed = Math.abs(hash);
  const [sky, glow, light] = palettes[seed % palettes.length];
  const scene = (seed >>> 18) % 3;
  return (
    <svg viewBox="0 0 160 90" className="size-full" aria-hidden preserveAspectRatio="xMidYMid slice">
      <defs>
        <linearGradient id={id} x2="0" y2="1">
          <stop stopColor={sky} /><stop offset=".7" stopColor={glow} /><stop offset="1" stopColor={light} />
        </linearGradient>
        <linearGradient id={id + '-orb'} x2=".3" y2="1">
          <stop stopColor={light} /><stop offset="1" stopColor={glow} />
        </linearGradient>
      </defs>
      <path fill={`url(#${id})`} d="M0 0H160V90H0z" />
      <g fill="white">
        {Array.from({ length: 34 }, (_, i) => (
          <rect key={i} x={(seed + i * 53 + i * i) % 160} y={(seed + i * 41) % 68} width={i % 3 ? .7 : 1.2} height={i % 3 ? .7 : 1.2} opacity={i % 2 ? .5 : .9} />
        ))}
        <path d="M32 27h1v2h2v1h-2v2h-1v-2h-2v-1h2zm88-15h1v2h2v1h-2v2h-1v-2h-2v-1h2z"/>
      </g>
      <g transform={`translate(${65 + (seed >>> 4) % 31} 42)`}>
        <circle r="29" fill={light} opacity=".08" />
        <circle r="24" fill={light} opacity=".14" />
        <circle r="20" fill={`url(#${id}-orb)`} />
        {scene === 1 && (
          <g stroke={glow} strokeWidth="1.4">
            {[1, 5, 9, 13, 17].map(y => <path key={y} d={`M-20 ${y}h40`} />)}
          </g>
        )}
        {!scene && <g transform="rotate(-18)" fill="none" stroke={light}>
          <path d="M-19-6C-76 1-10 13 32 4C48 1 35-4 19-6" strokeWidth="2" />
          <path d="M-19-8C-91 0-6 16 37 5C54 0 37-6 19-8" strokeWidth=".6" />
        </g>}
      </g>
      <g fill={sky} shapeRendering="crispEdges">
        <path opacity=".55" d="M0 59l15-8 5 3 10-4 12 10 8-3 16 9 31-4 10-8 5 1 14-11 13 12 12-4 9 6v32H0z"/>
        <path d="M0 51l17 12 8-2 14 10 14-3 14 6 30-2 24-14 7 5 11-8 9 4 12-8v39H0z" />
        {scene === 2 && <path d="M0 40h7v4h9v13h3V46h5v-3h4v3h5v20h8v-6h4v-5h3v5h4v10h61V54h6v-4h5v4h7v12h6V36h3v-7h1v7h5v13h6V39h8v51H0z" />}
      </g>
      {scene === 2 ? <path fill={light} d="M22 50h7v1h-7zm0 4h7v1h-7zm0 4h7v1h-7zm117-18h2v6h-2zm0 9h2v4h-2zm-21 8h10v1h-10zm1 4h4v1h-4zM6 49h4v2H6z" /> :
        <path fill="none" opacity=".68" stroke={light} strokeWidth=".55" d="M59 74h38m-55 2h65m-74 3h83m-96 5h112M76 74L50 90m23-16L15 90m64-16-7 16m12-16 17 16M88 74l48 16" />}
    </svg>
  );
}

export function GameCard({ game, onOpenGame, onOpenAuthor }: GameCardProps) {
  const native = game.kind === 'windows_exe';
  const Launch = native ? Download : Play;
  const badge = 'rounded-md bg-slate-950/85 px-2 py-1 text-xs font-medium text-white';
  return (
    <article className="hub-panel group flex min-w-0 flex-col overflow-hidden transition-colors hover:border-violet-400/60">
      <button type="button" onClick={() => onOpenGame(game)}
        className="flex w-full flex-1 flex-col text-left focus-visible:-outline-offset-2"
        aria-label={`${native ? '查看下载' : '开始试玩'} ${game.title}`}>
        <span className="relative block aspect-video w-full overflow-hidden bg-(--color-background)">
          {game.cover_url ? (
            <img src={game.cover_url} alt="" loading="lazy" className="size-full object-cover transition-transform duration-300 motion-safe:group-hover:scale-[1.035]" />
          ) : <GeneratedCover slug={game.slug} />}
          <span className="absolute inset-x-3 top-3 flex flex-wrap items-center gap-1.5">
            {game.category === AI_SLOP_CATEGORY && <span className={badge}>AI-Slop</span>}
            {!native && <span className={badge}>{game.kind === 'single_html' ? '单 HTML' : 'ZIP 工程'}</span>}
            {game.space_tags?.includes('restricted') && <span className={badge}>Restricted</span>}
            {game.space_tags?.includes('nsfw') && <span className={badge}>NSFW</span>}
            {(native || game.windows_entry_file) && <span className={badge}>{native ? 'Windows EXE' : 'Windows'}</span>}
            {game.has_android && <span className={badge}>Android</span>}
          </span>
          <span className="absolute right-3 bottom-3 grid size-9 place-items-center rounded-full border border-white/20 bg-black/60 text-white transition-colors group-hover:bg-violet-600">
            <Launch size={16} aria-hidden className={native ? '' : 'ml-0.5 fill-current'} />
          </span>
        </span>
        <span className="block w-full px-4 pt-4">
          <span className="line-clamp-2 font-heading text-lg leading-6 font-bold text-white group-hover:text-violet-200">{game.title}</span>
          <span className="mt-1.5 line-clamp-2 min-h-10 text-sm leading-5 text-(--color-muted-foreground)">
            {game.summary || (native ? '查看 Windows 版下载详情。' : '在浏览器中直接试玩。')}
          </span>
        </span>
      </button>
      <div className="mx-4 mt-3 flex min-w-0 items-center gap-2 overflow-hidden text-xs text-violet-200">
        {game.event_tags?.map(event => <a key={event.id} href={`/events/${event.id}`} title={event.title}
          className="inline-flex min-h-11 min-w-0 items-center text-teal-200 hover:underline"><span className="truncate">#{event.title}</span></a>)}
        {game.tags.map(tag => <span key={tag} className="truncate" title={tag}>#{tag}</span>)}
      </div>
      <div className="mx-4 mt-3 flex items-center justify-between gap-2 border-t border-white/10 py-1">
        <button type="button" onClick={() => onOpenAuthor(game.author_username)}
          className="flex min-h-11 min-w-0 items-center gap-2 rounded-lg text-sm text-slate-300 hover:text-white">
          <Avatar name={game.author_display_name} hue={game.author_avatar_hue} src={avatarUrl(game.author_id, game.author_avatar_version)} size="xs" />
          <span className="truncate">{game.author_display_name}</span>
        </button>
        <div className="font-mono-num flex shrink-0 items-center gap-2 text-xs text-slate-400">
          {!native && <span className="inline-flex items-center gap-1"><Play size={13} aria-hidden /><span className="sr-only">游玩</span>{game.play_count}</span>}
          <span className="inline-flex items-center gap-1">
            <Heart size={13} className={game.liked_by_me ? 'fill-current text-rose-400' : ''} aria-hidden /><span className="sr-only">点赞</span>{game.like_count}
          </span>
          <span className="inline-flex items-center gap-1"><MessageCircle size={13} aria-hidden /><span className="sr-only">评论</span>{game.comment_count}</span>
        </div>
      </div>
    </article>
  );
}
