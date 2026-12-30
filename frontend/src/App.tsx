import { lazy, Suspense, useCallback, useEffect, useState } from 'react';
import { X } from 'lucide-react';
import { api, type GameCardItem, type PublicAuthConfig, type UserPublic } from './api';
import { AuthModal } from './components/AuthModal';
import { Navbar } from './components/Navbar';
import { AdminPage } from './pages/AdminPage';
import { DashboardPage } from './pages/DashboardPage';
import { SettingsPage } from './pages/SettingsPage';
import { ExplorePage } from './pages/ExplorePage';
import { GameManagementPage } from './pages/GameManagementPage';
import { PlayPage } from './pages/PlayPage';
import { ProfilePage } from './pages/ProfilePage';

const EventsPage = lazy(() => import('./pages/EventsPage').then(m => ({default: m.EventsPage})));
const AdminEventsPage = lazy(() => import('./pages/AdminEventsPage').then(m => ({default: m.AdminEventsPage})));

type Route =
  | { page: 'explore'; aiSlop: boolean }
  | { page: 'events' | 'adminEvents'; eventId?: string }
  | { page: 'play'; slug: string; card?: GameCardItem; desktop?: boolean }
  | { page: 'profile'; username: string }
  | { page: 'manage'; gameKey: string }
  | { page: 'admin' }
  | { page: 'settings' }
  | { page: 'dashboard' };

function parseRoute(pathname: string): Route {
  const events = /^\/(admin\/)?events(?:\/(new|[0-9a-f-]{36}))?\/?$/.exec(pathname);
  if (events) return { page: events[1] ? 'adminEvents' : 'events', eventId: events[2] };
  if (/^\/admin\/?$/.test(pathname)) return { page: 'admin' };
  if (/^\/settings\/?$/.test(pathname)) return { page: 'settings' };
  if (/^\/(?:dashboard|manage\/games)\/?$/.test(pathname)) return { page: 'dashboard' };
  const manageMatch = /^\/manage\/games\/(new|[0-9a-f-]{36})\/?$/.exec(pathname);
  if (manageMatch) return { page: 'manage', gameKey: manageMatch[1] };
  const playMatch = /^\/(desktop\/)?play\/([^/]+)\/?$/.exec(pathname);
  if (playMatch) return { page: 'play', desktop: !!playMatch[1], slug: decodeRouteSegment(playMatch[2]) };
  const userMatch = /^\/u\/([^/]+)\/?$/.exec(pathname);
  if (userMatch) return { page: 'profile', username: decodeRouteSegment(userMatch[1]) };
  return { page: 'explore', aiSlop: /^\/ai-slop\/?$/.test(pathname) };
}

function decodeRouteSegment(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

const DEFAULT_AUTH_CONFIG: PublicAuthConfig = {
  github_enabled: false,
  desktop_github_enabled: false,
  github_allow_registration: true,
  github_allowed_org: '',
  github_private_space_org: '',
};

function checkedAccount(user: UserPublic) {
  return typeof user?.id === 'string' && user.id.trim() && user.id !== 'guest' ? user : 'failed' as const;
}

export function App() {
  const [route, setRoute] = useState<Route>(() => parseRoute(window.location.pathname));
  // An unavailable session must never be mistaken for the shared guest draft store.
  const [session, setSession] = useState<UserPublic | null | 'loading' | 'failed'>('loading');
  const user = typeof session === 'object' ? session : null;
  const authLoading = session === 'loading';
  const [authConfig, setAuthConfig] = useState<PublicAuthConfig>(DEFAULT_AUTH_CONFIG);
  const [banner, setBanner] = useState<{ kind: 'error' | 'ok'; text: string } | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [authMode, setAuthMode] = useState<'login' | 'register' | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);

  const navigate = useCallback((path: string, replace = false, card?: GameCardItem) => {
    const target = new URL(path, window.location.origin);
    if (window.location.href !== target.href) {
      if (replace) window.history.replaceState(null, '', path);
      else window.history.pushState(null, '', path);
    }
    const next = parseRoute(target.pathname);
    setRoute(next.page === 'play' && card?.slug === next.slug ? { ...next, card } : next);
    window.scrollTo({ top: 0 });
  }, []);

  function openGame(card: GameCardItem) {
    navigate(`/play/${card.slug}`, false, card);
  }

  const refreshAuthConfig = useCallback(() => {
    api
      .authConfig()
      .then(setAuthConfig)
      .catch(() => {});
  }, []);

  useEffect(() => {
    const onPop = () => setRoute(parseRoute(window.location.pathname));
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  useEffect(() => {
    if (route.page === 'dashboard' && window.location.pathname.startsWith('/manage/games')) {
      window.history.replaceState(null, '', `/dashboard${window.location.search}${window.location.hash}`);
    }
  }, [route]);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const err = params.get('auth_error');
    const ok = params.get('auth_ok');
    if (err || ok) {
      setBanner(err ? { kind: 'error', text: err } : { kind: 'ok', text: ok! });
      params.delete('auth_error');
      params.delete('auth_ok');
      const rest = params.toString();
      window.history.replaceState(null, '', `${window.location.pathname}${rest ? `?${rest}` : ''}`);
    }
  }, []);

  useEffect(() => {
    let active = true;
    function finish(result: UserPublic | null | 'failed') {
      // A successful login can arrive before the initial /auth/me response.
      if (active) setSession(current => current === 'loading' ? result : current);
    }
    api.me().then(({ user }) => finish(user === null ? null : checkedAccount(user)))
      .catch(() => finish('failed'));
    refreshAuthConfig();
    return () => { active = false; };
  }, [refreshAuthConfig]);

  async function handleLogout() {
    try {
      await api.logout();
    } catch {
      setBanner({ kind: 'error', text: '退出登录失败，请重试' });
      return;
    }
    setSession(null);
    if (requiresLogin || route.page === 'manage') navigate('/');
    setRefreshKey((k) => k + 1);
  }

  function openUpload() {
    if (!user) setAuthMode('login');
    navigate(route.page === 'explore' && route.aiSlop ? '/manage/games/new?category=AI-Slop' : '/manage/games/new');
  }

  function handlePasswordChanged() {
    setSession(null);
    setBanner({ kind: 'ok', text: '密码已保存，请使用新密码重新登录' });
    setAuthMode('login');
    setRefreshKey((k) => k + 1);
  }

  const eventId = new URLSearchParams(window.location.search).get('event');
  const submissionEvent = eventId && /^[0-9a-f-]{36}$/.test(eventId) ? eventId : undefined;
  const requiresLogin = route.page === 'admin' || route.page === 'adminEvents' || route.page === 'settings' || route.page === 'dashboard';

  const player = route.page === 'play' && (
    <PlayPage
      key={route.slug}
      slug={route.slug}
      card={route.card}
      desktop={route.desktop}
      authStatus={typeof session === 'string' ? session : 'ready'}
      user={user}
      refreshKey={refreshKey}
      onNavigate={navigate}
      onOpenAuth={(m) => setAuthMode(m)}
      onEditGame={(g) => navigate(`/manage/games/${g.id}`)}
    />
  );
  if (route.page === 'play' && route.desktop) {
    if (user) return player;
    return <main role="status" className="grid h-dvh place-items-center bg-[#101117] text-sm text-slate-300">
      {authLoading ? '正在验证账号…' : '请在 Games Hub 桌面端重新登录后再启动游戏。'}
    </main>;
  }

  return (
    <div className="ambient-bg flex min-h-dvh flex-col">
      <Navbar
        currentPage={route.page === 'explore' ? (route.aiSlop ? '/ai-slop' : '/') : route.page === 'events' ? '/events' : ''}
        user={user}
        searchQuery={searchQuery}
        onSearchChange={(q) => {
          setSearchQuery(q);
          if (route.page !== 'explore') navigate('/');
        }}
        onNavigate={(path) => {
          if (path === '/' || path === '/ai-slop') setSearchQuery('');
          navigate(path);
        }}
        onOpenAuth={(m) => setAuthMode(m)}
        onOpenUpload={openUpload}
        onLogout={handleLogout}
      />

      {banner && (
        <div className="mx-auto max-w-7xl px-4 pt-4 sm:px-6">
          <div
            role={banner.kind === 'error' ? 'alert' : 'status'}
            className={`flex items-center justify-between gap-3 rounded-xl border px-4 py-2.5 text-xs ${
              banner.kind === 'error'
                ? 'border-rose-500/40 bg-rose-500/15 text-rose-100'
                : 'border-emerald-500/40 bg-emerald-500/15 text-emerald-100'
            }`}
          >
            <span>{banner.text}</span>
            <button
              type="button"
              onClick={() => setBanner(null)}
              aria-label="关闭提示"
              className="cursor-pointer rounded p-1 hover:bg-white/10"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
        </div>
      )}

      {route.page === 'explore' && (
        <ExplorePage
          key={`${route.aiSlop}:${refreshKey}:${user?.id}`}
          onSearchChange={setSearchQuery}
          aiSlop={route.aiSlop}
          user={user}
          searchQuery={searchQuery}
          refreshKey={refreshKey}
          onOpenGame={openGame}
          onOpenAuthor={(username) => navigate(`/u/${username}`)}
          onOpenUpload={openUpload}
          onOpenAuth={(m) => setAuthMode(m)}
        />
      )}

      <Suspense fallback={<p className="p-6 text-center" role="status">加载活动…</p>}>
        {route.page === 'events' && (
          <EventsPage key={route.eventId ?? 'list'} eventId={route.eventId} user={user} onNavigate={navigate} onOpenAuth={setAuthMode} />
        )}

        {route.page === 'adminEvents' && user && (
          user.is_admin ? (
            <AdminEventsPage key={route.eventId ?? 'list'} eventId={route.eventId} onNavigate={navigate} />
          ) : (
            <main className="mx-auto max-w-3xl px-4 py-16 text-center">
              <h1 className="hub-title">仅管理员可管理活动</h1>
              <button type="button" className="hub-btn mt-5" onClick={() => navigate('/events')}>浏览活动</button>
            </main>
          )
        )}
      </Suspense>
      {player}

      {route.page === 'profile' && (
        <ProfilePage
          key={route.username}
          username={route.username}
          onOpenGame={openGame}
          viewer={user}
          refreshKey={refreshKey}
          onNavigate={navigate}
          onOpenUpload={openUpload}
          onOpenAuth={(m) => setAuthMode(m)}
        />
      )}

      {requiresLogin && !user && (
        <main className="mx-auto max-w-3xl px-4 py-16 text-center">
          {authLoading ? (
            <p role="status" className="text-slate-300">正在确认登录状态…</p>
          ) : (
            <>
              <h1 className="font-heading text-xl font-bold text-white">登录后继续</h1>
              <button type="button" className="hub-btn hub-primary mt-4" onClick={() => setAuthMode('login')}>
                登录
              </button>
            </>
          )}
        </main>
      )}

      {route.page === 'settings' && user && (
        <SettingsPage
          key={user.id}
          user={user}
          authConfig={authConfig}
          onNavigate={navigate}
          onUserUpdated={setSession}
          onPasswordChanged={handlePasswordChanged}
        />
      )}

      {route.page === 'dashboard' && user && (
        <DashboardPage key={user.id} user={user} onNavigate={navigate} onOpenUpload={openUpload} />
      )}

      {route.page === 'manage' && (
        <GameManagementPage
          key={`${user?.id ?? 'guest'}:${route.gameKey}`}
          gameKey={route.gameKey}
          submissionEvent={submissionEvent}
          user={user}
          authReady={!authLoading}
          onNavigate={navigate}
          onOpenAuth={() => setAuthMode('login')}
          onSaved={(game) => {
            setRefreshKey((k) => k + 1);
            if (route.gameKey === 'new') {
              const query = submissionEvent ? `?event=${submissionEvent}` : '';
              navigate(`/manage/games/${game.id}${query}`, true);
            }
            setBanner({ kind: 'ok', text: game.status === 'draft' ? '草稿已保存' : '已保存并发布' });
          }}
          onDeleted={() => {
            setRefreshKey((k) => k + 1);
            setBanner({ kind: 'ok', text: '作品已删除' });
            navigate('/dashboard');
          }}
        />
      )}

      {route.page === 'admin' && user && (
        <AdminPage
          user={user}
          onNavigate={navigate}
          onSettingsSaved={refreshAuthConfig}
          onUserUpdated={setSession}
        />
      )}

      <footer className="border-t border-white/10 px-4 py-6 text-center text-xs text-slate-400">
        <span>BUPT GAMES HUB · 游戏创作社区</span>
        <span className="mx-2 text-slate-600" aria-hidden="true">·</span>
        <a
          href="/docs/"
          className="text-violet-300/80 underline-offset-4 transition hover:text-violet-200 hover:underline"
        >
          文档中心
        </a>
      </footer>

      {authMode && (
        <AuthModal
          initialMode={authMode}
          authConfig={authConfig}
          onClose={() => setAuthMode(null)}
          onSuccess={(u) => {
            setSession(checkedAccount(u));
            setRefreshKey((k) => k + 1);
          }}
        />
      )}
    </div>
  );
}
