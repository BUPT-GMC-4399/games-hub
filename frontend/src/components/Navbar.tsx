import { useRef } from 'react';
import { BookOpen, CalendarDays, ChevronDown, Gamepad2, Bot, LayoutDashboard, LogIn, LogOut, Plus, Search, Settings, Shield, UserRound } from 'lucide-react';
import { avatarUrl, type UserPublic } from '../api';
import gamesHubIcon from '../assets/games-hub-icon.png';
import { OrgVerifiedBadge } from './OrgVerifiedBadge';

interface NavbarProps {
  currentPage: string;
  user: UserPublic | null;
  searchQuery: string;
  onSearchChange: (q: string) => void;
  onNavigate: (path: string) => void;
  onOpenAuth: (mode: 'login' | 'register') => void;
  onOpenUpload: () => void;
  onLogout: () => void;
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
          className="absolute inset-0 h-full w-full bg-(--color-card) object-cover"
          onError={(e) => { e.currentTarget.hidden = true; }}
        />
      )}
    </span>
  );
}

export function Navbar({
  currentPage,
  user,
  searchQuery,
  onSearchChange,
  onNavigate,
  onOpenAuth,
  onOpenUpload,
  onLogout,
}: NavbarProps) {
  const accountMenu = useRef<HTMLDetailsElement>(null);
  const menuItem = 'flex min-h-11 w-full cursor-pointer items-center gap-2.5 rounded-lg px-3 text-left text-sm text-slate-200 hover:bg-violet-400/15 focus-visible:outline-2 focus-visible:outline-violet-400';
  function closeAccountMenu() {
    if (accountMenu.current) accountMenu.current.open = false;
  }

  function openAccountPage(path: string) {
    closeAccountMenu();
    onNavigate(path);
  }

  return (
    <header className="relative top-0 z-40 border-b border-white/10 bg-(--color-background)/95 backdrop-blur-xl [@media(min-width:64rem)_and_(min-height:32rem)]:sticky">
      <div className="mx-auto flex max-w-7xl flex-wrap items-center gap-x-2 px-4 pt-2 sm:gap-x-4 sm:px-6 lg:h-[4.5rem] lg:flex-nowrap lg:pt-0 xl:gap-x-7">
        <button
          type="button"
          aria-label="BUPT GAMES HUB 游戏广场"
          onClick={() => onNavigate('/')}
          className="flex min-h-11 shrink-0 items-center gap-2 rounded-lg font-heading font-bold tracking-tight text-white"
        >
          <img src={gamesHubIcon} alt="" width={42} height={42} className="size-9 sm:size-11" />
          <span className="flex flex-col items-start leading-none">
            <span className="text-[10px] tracking-[.25em] text-violet-300">BUPT</span>
            <span className="mt-0.5 whitespace-nowrap text-sm sm:text-base">GAMES HUB</span>
          </span>
        </button>

        <nav aria-label="主导航" className="order-last flex w-full items-stretch justify-between gap-1 sm:justify-start sm:gap-5 lg:order-none lg:h-full lg:w-auto lg:shrink-0">
          {[
            { href: '/', label: '游戏广场', icon: Gamepad2 },
            { href: '/ai-slop', label: 'AI-Slop', icon: Bot },
            { href: '/events', label: '活动', icon: CalendarDays },
          ].map(({ href, label, icon: Icon }) => (
            <a key={href} href={href} aria-current={currentPage === href ? 'page' : undefined}
              className="inline-flex min-h-12 items-center justify-center gap-1.5 border-b-2 border-transparent px-1 text-sm font-semibold text-slate-300 hover:text-white aria-[current=page]:border-violet-400 aria-[current=page]:text-violet-200 max-sm:flex-1"
              onClick={(e) => {
                if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
                e.preventDefault();
                onNavigate(href);
              }}>
              <Icon size={17} aria-hidden />
              {label}
            </a>
          ))}
        </nav>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!currentPage || currentPage === '/events') onNavigate('/');
          }}
          role="search"
          className="relative ml-auto hidden min-w-0 max-w-xs flex-1 sm:block"
        >
          <Search className="pointer-events-none absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-slate-400" aria-hidden />
          <input type="search" value={searchQuery} onChange={(e) => onSearchChange(e.target.value)}
            placeholder={currentPage === '/ai-slop' ? '搜索 AI-Slop 作品' : '搜索游戏或作者'}
            aria-label="搜索游戏"
            className="hub-input bg-(--color-surface) pl-10" />
        </form>

        <div className="ml-auto flex shrink-0 items-center gap-1 sm:ml-0 sm:gap-2">
          <a href="/docs/" aria-label="文档中心" title="文档中心"
            className="hidden min-h-11 min-w-11 items-center justify-center gap-1.5 rounded-xl text-sm text-slate-300 hover:bg-white/5 hover:text-white min-[400px]:inline-flex xl:px-2">
            <BookOpen size={17} aria-hidden />
            <span className="hidden xl:inline">文档</span>
          </a>
          <button type="button" onClick={onOpenUpload} aria-label="上传作品"
            className="hub-btn hub-primary min-w-11 px-2 lg:px-3.5">
            <Plus size={18} aria-hidden />
            <span className="hidden lg:inline">上传作品</span>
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
                className="flex h-11 cursor-pointer list-none items-center gap-1.5 rounded-xl px-1.5 text-sm font-medium text-slate-100 hover:bg-white/5 focus-visible:outline-2 focus-visible:outline-violet-400 min-[375px]:px-2 sm:gap-2 sm:px-2.5 [&::-webkit-details-marker]:hidden"
              >
                <Avatar name={user.display_name} hue={user.avatar_hue} src={avatarUrl(user.id, user.avatar_version)} />
                <span className="hidden max-w-28 truncate xl:inline">{user.display_name}</span>
                {user.can_access_private_space && <OrgVerifiedBadge size="sm" />}
                <ChevronDown className="hidden h-4 w-4 text-slate-400 min-[375px]:block" aria-hidden="true" />
              </summary>
              <div className="absolute right-0 top-full mt-2 w-52 rounded-xl border border-violet-300/20 bg-(--color-card) p-1.5 shadow-xl">
                {user.is_admin && (
                  <>
                    <button type="button" className={menuItem} onClick={() => openAccountPage('/admin/events')}>
                      <CalendarDays size={16} aria-hidden /> 活动管理
                    </button>
                    <button type="button" className={menuItem} onClick={() => openAccountPage('/admin')}>
                      <Shield size={16} aria-hidden /> 管理员配置
                    </button>
                  </>
                )}
                <button type="button" className={menuItem} onClick={() => openAccountPage('/dashboard')}>
                  <LayoutDashboard className="h-4 w-4" aria-hidden="true" /> 我的看板
                </button>
                <button type="button" className={menuItem} onClick={() => openAccountPage('/settings')}>
                  <Settings className="h-4 w-4" aria-hidden="true" /> 个人配置
                </button>
                <button type="button" className={menuItem} onClick={() => openAccountPage(`/u/${user.username}`)}>
                  <UserRound className="h-4 w-4" aria-hidden="true" /> 公开主页
                </button>
                <div className="mt-1 border-t border-violet-300/12 pt-1">
                  <button type="button" className={menuItem} onClick={() => { closeAccountMenu(); onLogout(); }}>
                    <LogOut className="h-4 w-4" aria-hidden="true" /> 退出登录
                  </button>
                </div>
              </div>
            </details>
          ) : (
            <button
              type="button"
              onClick={() => onOpenAuth('login')}
              className="hub-btn px-2.5 sm:px-3.5"
            >
              <LogIn className="hidden size-4 text-violet-300 sm:block" aria-hidden />
              <span>登录 / 注册</span>
            </button>
          )}
        </div>
      </div>
    </header>
  );
}
