import { useCallback, useEffect, useState } from 'react';
import { X } from 'lucide-react';
import { api, type GameDetail, type PublicAuthConfig, type UserPublic } from './api';
import { AuthModal } from './components/AuthModal';
import { Navbar } from './components/Navbar';
import { UploadModal } from './components/UploadModal';
import { AdminPage } from './pages/AdminPage';
import { ExplorePage } from './pages/ExplorePage';
import { PlayPage } from './pages/PlayPage';
import { ProfilePage } from './pages/ProfilePage';

type Route =
  | { page: 'explore' }
  | { page: 'play'; slug: string }
  | { page: 'profile'; username: string }
  | { page: 'admin' };

function parseRoute(pathname: string): Route {
  if (/^\/admin\/?$/.test(pathname)) return { page: 'admin' };
  const playMatch = /^\/play\/([^/]+)\/?$/.exec(pathname);
  if (playMatch) return { page: 'play', slug: decodeURIComponent(playMatch[1]) };
  const userMatch = /^\/u\/([^/]+)\/?$/.exec(pathname);
  if (userMatch) return { page: 'profile', username: decodeURIComponent(userMatch[1]) };
  return { page: 'explore' };
}

const DEFAULT_AUTH_CONFIG: PublicAuthConfig = {
  github_enabled: false,
  github_allow_registration: true,
  github_allowed_org: '',
};

export function App() {
  const [route, setRoute] = useState<Route>(() => parseRoute(window.location.pathname));
  const [user, setUser] = useState<UserPublic | null>(null);
  const [authConfig, setAuthConfig] = useState<PublicAuthConfig>(DEFAULT_AUTH_CONFIG);
  const [banner, setBanner] = useState<{ kind: 'error' | 'ok'; text: string } | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [activeTag, setActiveTag] = useState('');
  const [authMode, setAuthMode] = useState<'login' | 'register' | null>(null);
  const [uploadOpen, setUploadOpen] = useState(false);
  const [editingGame, setEditingGame] = useState<GameDetail | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);

  const navigate = useCallback((path: string) => {
    if (window.location.pathname !== path) {
      window.history.pushState(null, '', path);
    }
    setRoute(parseRoute(path));
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, []);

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
    api
      .me()
      .then((res) => setUser(res.user))
      .catch(() => {});
    refreshAuthConfig();
  }, [refreshAuthConfig]);

  async function handleLogout() {
    await api.logout().catch(() => {});
    setUser(null);
    if (route.page === 'admin') navigate('/');
    setRefreshKey((k) => k + 1);
  }

  function handleSelectTag(tag: string) {
    setActiveTag(tag);
    navigate('/');
  }

  return (
    <div className="ambient-bg min-h-screen">
      <Navbar
        user={user}
        searchQuery={searchQuery}
        onSearchChange={(q) => {
          setSearchQuery(q);
          if (route.page !== 'explore') navigate('/');
        }}
        onNavigate={navigate}
        onOpenAuth={(m) => setAuthMode(m)}
        onOpenUpload={() => {
          setEditingGame(null);
          setUploadOpen(true);
        }}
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
          user={user}
          searchQuery={searchQuery}
          activeTag={activeTag}
          refreshKey={refreshKey}
          onClearTag={() => setActiveTag('')}
          onOpenGame={(slug) => navigate(`/play/${slug}`)}
          onOpenAuthor={(username) => navigate(`/u/${username}`)}
          onOpenUpload={() => {
            setEditingGame(null);
            setUploadOpen(true);
          }}
          onOpenAuth={(m) => setAuthMode(m)}
        />
      )}

      {route.page === 'play' && (
        <PlayPage
          key={route.slug}
          slug={route.slug}
          user={user}
          refreshKey={refreshKey}
          onNavigate={navigate}
          onSelectTag={handleSelectTag}
          onOpenAuth={(m) => setAuthMode(m)}
          onEditGame={(g) => {
            setEditingGame(g);
            setUploadOpen(true);
          }}
        />
      )}

      {route.page === 'profile' && (
        <ProfilePage
          username={route.username}
          viewer={user}
          authConfig={authConfig}
          refreshKey={refreshKey}
          onNavigate={navigate}
          onOpenUpload={() => {
            setEditingGame(null);
            setUploadOpen(true);
          }}
          onOpenAuth={(m) => setAuthMode(m)}
          onViewerUpdated={(u) => setUser(u)}
        />
      )}

      {route.page === 'admin' && (
        <AdminPage
          user={user}
          onNavigate={navigate}
          onSettingsSaved={refreshAuthConfig}
        />
      )}

      <footer className="border-t border-violet-300/10 py-6 text-center text-xs text-slate-500">
        Games Hub · 网页游戏共建与试玩社区 · Rust · Poem · PostgreSQL · React · Vite
      </footer>

      {authMode && (
        <AuthModal
          initialMode={authMode}
          authConfig={authConfig}
          onClose={() => setAuthMode(null)}
          onSuccess={(u) => {
            setUser(u);
            setRefreshKey((k) => k + 1);
          }}
        />
      )}

      {uploadOpen && (
        <UploadModal
          editing={editingGame}
          onClose={() => {
            setUploadOpen(false);
            setEditingGame(null);
          }}
          onSaved={(saved) => {
            setRefreshKey((k) => k + 1);
            navigate(`/play/${saved.slug}`);
          }}
        />
      )}
    </div>
  );
}
