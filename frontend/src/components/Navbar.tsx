import { Gamepad2, LogIn, LogOut, Plus, Search, Shield } from 'lucide-react';
import type { UserPublic } from '../api';

interface NavbarProps {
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
  size = 'sm',
}: {
  name: string;
  hue: number;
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
  const letter = (name.trim()[0] || '?').toUpperCase();
  return (
    <span
      aria-hidden="true"
      className={`${sizeCls} inline-flex shrink-0 items-center justify-center rounded-full font-heading font-bold text-white shadow-inner ring-1 ring-white/15`}
      style={{
        background: `linear-gradient(135deg, hsl(${hue}, 78%, 54%), hsl(${(hue + 48) % 360}, 82%, 48%))`,
      }}
    >
      {letter}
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
  onLogout,
}: NavbarProps) {
  return (
    <header className="sticky top-0 z-40 border-b border-violet-300/12 bg-[#0B0B19]/82 backdrop-blur-xl">
      <div className="mx-auto flex h-16 max-w-7xl items-center gap-3 px-4 sm:px-6">
        <button
          type="button"
          onClick={() => onNavigate('/')}
          className="group flex shrink-0 cursor-pointer items-center gap-2.5 rounded-xl px-1.5 py-1 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-400"
        >
          <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-violet-600 to-rose-500 text-white shadow-lg shadow-violet-600/25 transition-transform duration-200 group-hover:scale-105">
            <Gamepad2 className="h-5 w-5" aria-hidden="true" />
          </span>
          <span className="hidden sm:block">
            <span className="block font-heading text-base font-bold leading-none tracking-tight text-slate-50">
              GAMES HUB
            </span>
            <span className="mt-0.5 block text-[11px] font-medium text-violet-300/80">
              Web 游戏共建站
            </span>
          </span>
        </button>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            onNavigate('/');
          }}
          className="relative mx-auto flex-1 max-w-md"
        >
          <Search
            className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400"
            aria-hidden="true"
          />
          <input
            type="search"
            value={searchQuery}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder="搜索游戏标题、简介或作者..."
            aria-label="搜索游戏"
            className="h-10 w-full rounded-xl border border-violet-300/15 bg-[#141326] pl-10 pr-4 text-sm text-slate-100 placeholder:text-slate-400 transition-colors focus:border-violet-400/70 focus:outline-none focus:ring-2 focus:ring-violet-500/30"
          />
        </form>

        <div className="flex shrink-0 items-center gap-2">
          <button
            type="button"
            onClick={() => (user ? onOpenUpload() : onOpenAuth('login'))}
            className="inline-flex h-10 cursor-pointer items-center gap-1.5 rounded-xl bg-gradient-to-r from-violet-600 to-rose-500 px-3.5 text-sm font-semibold text-white shadow-md shadow-violet-700/25 transition hover:brightness-110 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-400"
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
            <span className="hidden sm:inline">上传作品</span>
          </button>

          {user ? (
            <>
              {user.is_admin && (
                <button
                  type="button"
                  onClick={() => onNavigate('/admin')}
                  title="管理员配置"
                  className="inline-flex h-10 cursor-pointer items-center gap-1.5 rounded-xl border border-amber-400/35 bg-amber-500/15 px-3 text-xs font-semibold text-amber-200 transition hover:bg-amber-500/25 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400"
                >
                  <Shield className="h-4 w-4" aria-hidden="true" />
                  <span className="hidden md:inline">管理配置</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => onNavigate(`/u/${user.username}`)}
                className="inline-flex h-10 cursor-pointer items-center gap-2 rounded-xl border border-violet-300/15 bg-[#16152B] px-2.5 text-sm font-medium text-slate-100 transition hover:border-violet-400/45 hover:bg-[#1E1C35] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-400"
                title={`@${user.username}`}
              >
                <Avatar name={user.display_name} hue={user.avatar_hue} size="xs" />
                <span className="hidden max-w-[100px] truncate md:inline">{user.display_name}</span>
              </button>
              <button
                type="button"
                onClick={onLogout}
                aria-label="退出登录"
                title="退出登录"
                className="inline-flex h-10 w-10 cursor-pointer items-center justify-center rounded-xl border border-violet-300/15 bg-[#16152B] text-slate-300 transition hover:border-rose-400/40 hover:text-rose-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-400"
              >
                <LogOut className="h-4 w-4" aria-hidden="true" />
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={() => onOpenAuth('login')}
              className="inline-flex h-10 cursor-pointer items-center gap-1.5 rounded-xl border border-violet-300/20 bg-[#16152B] px-3.5 text-sm font-medium text-slate-100 transition hover:border-violet-400/50 hover:bg-[#1E1C35] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-400"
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
