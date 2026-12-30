import { useEffect, useState } from 'react';
import { ArrowLeft, Heart, Play, Plus, Settings, UserCheck, UserPlus, Users } from 'lucide-react';
import { api, avatarUrl, type GameCardItem, type ProfileData, type UserPublic } from '../api';
import { GitHubIcon } from '../components/AuthModal';
import { GameCard } from '../components/GameCard';
import { Avatar } from '../components/Navbar';
import { OrgVerifiedBadge } from '../components/OrgVerifiedBadge';

interface ProfilePageProps {
  username: string;
  viewer: UserPublic | null;
  refreshKey: number;
  onNavigate: (path: string) => void;
  onOpenGame: (game: GameCardItem) => void;
  onOpenUpload: () => void;
  onOpenAuth: (mode: 'login' | 'register') => void;
}

export function ProfilePage({
  username,
  viewer,
  refreshKey,
  onNavigate,
  onOpenGame,
  onOpenUpload,
  onOpenAuth,
}: ProfilePageProps) {
  const [profile, setProfile] = useState<ProfileData | null>(null);
  const [tab, setTab] = useState<'games' | 'liked'>('games');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [followError, setFollowError] = useState('');
  const [followPending, setFollowPending] = useState(false);
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    api
      .getProfile(username)
      .then((data) => {
        if (cancelled) return;
        setProfile(data);
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : '加载主页失败');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [username, refreshKey]);

  async function handleFollow() {
    if (!profile || followPending) return;
    if (!viewer) {
      onOpenAuth('login');
      return;
    }
    setFollowPending(true);
    setFollowError('');
    try {
      const res = await api.toggleFollow(profile.user.username);
      setProfile((current) => current && ({
        ...current,
        is_following: res.following,
        follower_count: res.follower_count,
      }));
    } catch {
      setFollowError('更新关注失败，请重试');
    } finally {
      setFollowPending(false);
    }
  }

  if (loading) {
    return (
      <main className="mx-auto max-w-7xl px-4 py-8 sm:px-6">
        <div role="status" className="h-44 animate-pulse hub-panel">
          <span className="sr-only">正在加载创作者主页…</span>
        </div>
      </main>
    );
  }

  if (error || !profile) {
    return (
      <main className="mx-auto max-w-3xl px-4 py-16 text-center">
        <p role="alert" className="text-rose-300">{error || '未找到该创作者'}</p>
        <button
          type="button"
          onClick={() => onNavigate('/')}
          className="hub-btn hub-primary mt-4"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          返回游戏广场
        </button>
      </main>
    );
  }

  const isMe = viewer?.id === profile.user.id;
  const shownList = tab === 'games' ? profile.games : profile.liked_games;

  return (
    <main className="mx-auto max-w-7xl px-4 pb-16 pt-6 sm:px-6">
      <button
        type="button"
        onClick={() => onNavigate('/')}
        className="mb-3 inline-flex min-h-11 items-center gap-2 text-sm text-slate-300 hover:text-violet-200"
      >
        <ArrowLeft className="h-4 w-4" aria-hidden="true" />
        返回广场
      </button>

      <section className="hub-panel bg-linear-to-br from-violet-500/10 to-transparent p-5 sm:p-8">
        <div className="flex flex-wrap items-start justify-between gap-5">
          <div className="flex min-w-0 items-start gap-3 sm:gap-4">
            <Avatar name={profile.user.display_name} hue={profile.user.avatar_hue} src={avatarUrl(profile.user.id, profile.user.avatar_version)} size="lg" />
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="hub-title">
                  {profile.user.display_name}
                </h1>
                {profile.user.can_access_private_space && <OrgVerifiedBadge size="md" />}
                {profile.user.is_admin && (
                  <span className="rounded-full border border-amber-400/35 bg-amber-500/20 px-2.5 py-0.5 text-xs font-semibold text-amber-200">
                    管理员
                  </span>
                )}
              </div>
              <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-violet-300/80">
                <span>@{profile.user.username}</span>
                {profile.user.github_login && (
                  <span className="inline-flex items-center gap-1 rounded-full border border-slate-400/25 bg-slate-800/60 px-2 py-0.5 text-xs text-slate-200">
                    <GitHubIcon className="h-3 w-3" />@{profile.user.github_login}
                  </span>
                )}
              </div>
              <p className="mt-2 max-w-xl text-sm leading-6 text-slate-300">
                {profile.user.bio || '这位创作者很神秘，还没有留下个人简介。'}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {isMe ? (
              <>
                <button
                  type="button"
                  onClick={() => onNavigate('/settings')}
                  className="hub-btn"
                >
                  <Settings className="h-4 w-4" aria-hidden="true" />
                  个人配置
                </button>
                <button
                  type="button"
                  onClick={onOpenUpload}
                  className="hub-btn hub-primary"
                >
                  <Plus className="h-4 w-4" aria-hidden="true" />
                  上传作品
                </button>
              </>
            ) : (
              <button
                type="button"
                onClick={handleFollow}
                aria-pressed={profile.is_following}
                disabled={followPending}
                className={profile.is_following ? 'hub-btn' : 'hub-btn hub-primary'}
              >
                {profile.is_following ? (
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
          </div>
        </div>

        {followError && <p role="alert" className="mt-3 text-sm text-rose-300">{followError}</p>}
        <dl className="mt-6 grid grid-cols-3 gap-y-4 border-t border-white/10 pt-5 sm:grid-cols-5">
          {[
            { label: '发布作品', value: profile.game_count, icon: Plus },
            { label: '累计游玩', value: profile.total_plays, icon: Play },
            { label: '获赞总数', value: profile.total_likes, icon: Heart },
            { label: '关注者', value: profile.follower_count, icon: Users },
            { label: '正在关注', value: profile.following_count, icon: Users },
          ].map((stat) => (
            <div
              key={stat.label}
              className="flex flex-col-reverse gap-1 sm:pl-4 sm:not-first:border-l sm:not-first:border-white/10"
            >
              <dt className="text-xs text-slate-400">{stat.label}</dt>
              <dd className="font-mono-num text-xl font-bold text-white">
                {stat.value}
              </dd>
            </div>
          ))}
        </dl>
      </section>

      <div className="mt-6 flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => setTab('games')}
          aria-pressed={tab === 'games'}
          className="hub-tab"
        >
          发布的作品 ({profile.games.length})
        </button>
        <button
          type="button"
          onClick={() => setTab('liked')}
          aria-pressed={tab === 'liked'}
          className="hub-tab"
        >
          赞过的作品 ({profile.liked_games.length})
        </button>
      </div>

      <section className="mt-5">
        {shownList.length === 0 ? (
          <div className="hub-panel border-dashed py-14 text-center text-sm text-slate-400">
            {tab === 'games' ? '还没有发布任何作品' : '还没有赞过任何作品'}
          </div>
        ) : (
          <div className="game-grid">
            {shownList.map((g) => (
              <GameCard
                key={g.id}
                game={g}
                onOpenGame={onOpenGame}
                onOpenAuthor={(u) => onNavigate(`/u/${u}`)}
              />
            ))}
          </div>
        )}
      </section>
    </main>
  );
}
