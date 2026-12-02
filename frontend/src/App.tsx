import { useCallback, useEffect, useState } from 'react';
import { api, type GameDetail, type UserPublic } from './api';
import { AuthModal } from './components/AuthModal';
import { Navbar } from './components/Navbar';
import { UploadModal } from './components/UploadModal';
import { ExplorePage } from './pages/ExplorePage';
import { PlayPage } from './pages/PlayPage';
import { ProfilePage } from './pages/ProfilePage';

type Route =
  | { page: 'explore' }
  | { page: 'play'; slug: string }
  | { page: 'profile'; username: string };

function parseRoute(pathname: string): Route {
  const playMatch = /^\/play\/([^/]+)\/?$/.exec(pathname);
  if (playMatch) return { page: 'play', slug: decodeURIComponent(playMatch[1]) };
  const userMatch = /^\/u\/([^/]+)\/?$/.exec(pathname);
  if (userMatch) return { page: 'profile', username: decodeURIComponent(userMatch[1]) };
  return { page: 'explore' };
}

export function App() {
  const [route, setRoute] = useState<Route>(() => parseRoute(window.location.pathname));
  const [user, setUser] = useState<UserPublic | null>(null);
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

  useEffect(() => {
    const onPop = () => setRoute(parseRoute(window.location.pathname));
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  useEffect(() => {
    api
      .me()
      .then((res) => setUser(res.user))
      .catch(() => {});
  }, []);

  async function handleLogout() {
    await api.logout().catch(() => {});
    setUser(null);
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

      <footer className="border-t border-violet-300/10 py-6 text-center text-xs text-slate-500">
        Games Hub · 网页游戏共建与试玩社区 · Rust · Poem · PostgreSQL · React · Vite
      </footer>

      {authMode && (
        <AuthModal
          initialMode={authMode}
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
