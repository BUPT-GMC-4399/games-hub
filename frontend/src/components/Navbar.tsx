import { useRef } from 'react';
import { BookOpen, ChevronDown, FolderOpen, Gamepad2, LayoutDashboard, LogIn, Plus, Search, Settings, Shield, UserRound } from 'lucide-react';
import { avatarUrl, type UserPublic } from '../api';

interface NavbarProps {
  user: UserPublic | null;
  searchQuery: string;
  onSearchChange: (q: string) => void;
  onNavigate: (path: string) => void;
  onOpenAuth: (mode: 'login' | 'register') => void;
  onOpenUpload: () => void;
}

export function Avatar({
  name,
  hue,
  src,
  size = 'sm',
}: {
  name: string;
  hue: number;
  src?: string;
  size?: 'xs' | 'sm' | 'md' | 'lg';
}) {
  const sizeCls =
    size === 'xs'
      ? 'h-6 w-6 text-[11px]'
      : size === 'sm'
        ? 'h-8 w-8 text-xs'
        : size === 'md'
          ? 'h-10 w-10 text-sm'
          : 'h-16 w-16 text-xl';
  const letter = (Array.from(name.trim())[0] || '?').toUpperCase();
  return (
    <span
      aria-hidden="true"
      className={`${sizeCls} relative inline-flex shrink-0 items-center justify-center overflow-hidden rounded-full font-heading font-bold text-white shadow-inner ring-1 ring-white/15`}
      style={{
        background: `linear-gradient(135deg, hsl(${hue}, 78%, 54%), hsl(${(hue + 48) % 360}, 82%, 48%))`,
      }}
    >
      {letter}
      {src && (
        <img
          key={src}
          src={src}
          alt=""
          className="absolute inset-0 h-full w-full bg-[#151428] object-cover"
          onError={(e) => { e.currentTarget.hidden = true; }}
        />
      )}
    </span>
  );
}

export function Navbar({
  user,
  searchQuery,
  onSearchChange,
  onNavigate,
  onOpenAuth,
  onOpenUpload,
}: NavbarProps) {
  const accountMenu = useRef<HTMLDetailsElement>(null);
  const menuItem = 'flex min-h-11 w-full cursor-pointer items-center gap-2.5 rounded-lg px-3 text-left text-sm text-slate-200 hover:bg-violet-400/15 focus-visible:outline-2 focus-visible:outline-violet-400';
  function openAccountPage(path: string) {
    if (accountMenu.current) accountMenu.current.open = false;
    onNavigate(path);
  }

  return (
    <header className="top-0 z-40 border-b border-violet-300/12 bg-[#0B0B19]/82 backdrop-blur-xl [@media(min-width:40rem)_and_(min-height:32rem)]:sticky">
      <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-x-3 gap-y-2 px-4 py-2 sm:h-16 sm:flex-nowrap sm:px-6 sm:py-0">
        <button
          type="button"
          aria-label="Games Hub 游戏广场"
          onClick={() => onNavigate('/')}
          className="group flex shrink-0 cursor-pointer items-center gap-2.5 rounded-xl px-1.5 py-1 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-400"
        >
          <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-violet-600 to-rose-500 text-white shadow-lg shadow-violet-600/25 transition-transform duration-200 group-hover:scale-105">
            <Gamepad2 className="h-5 w-5" aria-hidden="true" />
          </span>
          <span className="hidden min-[360px]:block">
            <span className="block font-heading text-base font-bold leading-none tracking-tight text-slate-50">
              GAMES HUB
            </span>
            <span className="mt-0.5 hidden text-[11px] font-medium text-violet-300/80 sm:block">
              Web 游戏共建站
            </span>
          </span>
        </button>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            onNavigate('/');
          }}
          role="search"
          className="relative order-last w-full min-w-0 sm:order-none sm:mx-auto sm:max-w-md sm:flex-1"
        >
          <Search
            className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400"
            aria-hidden="true"
          />
          <input
            type="search"
            value={searchQuery}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder="搜索游戏或作者"
            aria-label="搜索游戏"
            className="h-11 w-full rounded-xl border border-violet-300/15 bg-[#141326] pl-10 pr-4 text-base text-slate-100 placeholder:text-slate-400 transition-colors focus:border-violet-400/70 focus:outline-none focus:ring-2 focus:ring-violet-500/30 sm:text-sm"
          />
        </form>

        <div className="flex shrink-0 items-center gap-2">
          <a
            href="/docs/"
            aria-label="文档中心"
            className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-violet-300/15 bg-[#141326] px-3 text-sm font-medium text-slate-200 transition hover:border-violet-400/50 hover:bg-[#1E1C35] hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-400"
          >
            <BookOpen className="h-4 w-4 text-violet-300" aria-hidden="true" />
            <span className="hidden md:inline">文档</span>
          </a>

          <button
            type="button"
            onClick={() => (user ? onOpenUpload() : onOpenAuth('login'))}
            aria-label="上传作品"
            className="inline-flex h-11 cursor-pointer items-center gap-1.5 rounded-xl bg-gradient-to-r from-violet-600 to-rose-500 px-3.5 text-sm font-semibold text-white shadow-md shadow-violet-700/25 transition hover:brightness-110 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-400"
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
            <span className="hidden sm:inline">上传作品</span>
          </button>

          {user ? (
            <details
              ref={accountMenu}
              className="relative"
              onBlur={(e) => {
                if (!e.currentTarget.contains(e.relatedTarget)) e.currentTarget.open = false;
              }}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  e.currentTarget.open = false;
                  e.currentTarget.querySelector('summary')?.focus();
                }
              }}
            >
              <summary
                aria-label="账号菜单"
                className="flex h-11 cursor-pointer list-none items-center gap-2 rounded-xl border border-violet-300/15 bg-[#16152B] px-2.5 text-sm font-medium text-slate-100 hover:bg-[#1E1C35] focus-visible:outline-2 focus-visible:outline-violet-400 [&::-webkit-details-marker]:hidden"
              >
                <Avatar name={user.display_name} hue={user.avatar_hue} src={avatarUrl(user.id, user.avatar_version)} />
                <span className="hidden max-w-28 truncate md:inline">{user.display_name}</span>
                <ChevronDown className="h-4 w-4 text-slate-400" aria-hidden="true" />
              </summary>
              <div className="absolute right-0 top-full mt-2 w-52 rounded-xl border border-violet-300/20 bg-[#17162C] p-1.5 shadow-xl">
                <button type="button" className={menuItem} onClick={() => openAccountPage('/dashboard')}>
                  <LayoutDashboard className="h-4 w-4" aria-hidden="true" /> 我的看板
                </button>
                <button type="button" className={menuItem} onClick={() => openAccountPage('/manage/games')}>
                  <FolderOpen className="h-4 w-4" aria-hidden="true" /> 我的作品
                </button>
                <button type="button" className={menuItem} onClick={() => openAccountPage('/settings')}>
                  <Settings className="h-4 w-4" aria-hidden="true" /> 个人配置
                </button>
                <button type="button" className={menuItem} onClick={() => openAccountPage(`/u/${user.username}`)}>
                  <UserRound className="h-4 w-4" aria-hidden="true" /> 公开主页
                </button>
                {user.is_admin && (
                  <button type="button" className={menuItem} onClick={() => openAccountPage('/admin')}>
                    <Shield className="h-4 w-4" aria-hidden="true" /> 管理员配置
                  </button>
                )}
              </div>
            </details>
          ) : (
            <button
              type="button"
              onClick={() => onOpenAuth('login')}
              className="inline-flex h-11 cursor-pointer items-center gap-1.5 rounded-xl border border-violet-300/20 bg-[#16152B] px-3.5 text-sm font-medium text-slate-100 transition hover:border-violet-400/50 hover:bg-[#1E1C35] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-400"
            >
              <LogIn className="h-4 w-4 text-violet-300" aria-hidden="true" />
              <span>登录 / 注册</span>
            </button>
          )}
        </div>
      </div>
    </header>
  );
}
