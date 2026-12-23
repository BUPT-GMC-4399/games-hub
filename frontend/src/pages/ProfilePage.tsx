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
      <main className="mx-auto max-w-6xl px-4 py-8 sm:px-6">
        <div role="status" className="h-44 animate-pulse rounded-3xl bg-[#151428]">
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
          className="mt-4 inline-flex h-10 cursor-pointer items-center gap-2 rounded-xl bg-violet-600 px-4 text-sm font-semibold text-white"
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
    <main className="mx-auto max-w-6xl px-4 pb-16 pt-6 sm:px-6">
      <button
        type="button"
        onClick={() => onNavigate('/')}
        className="mb-4 inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-xl border border-violet-300/15 bg-[#141326] px-3 text-xs font-medium text-slate-300 transition hover:border-violet-400/40 hover:text-white"
      >
        <ArrowLeft className="h-4 w-4" aria-hidden="true" />
        返回广场
      </button>

      <section className="rounded-3xl border border-violet-300/18 bg-gradient-to-br from-[#171530] to-[#121124] p-4 sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-5">
          <div className="flex min-w-0 items-start gap-3 sm:gap-4">
            <Avatar name={profile.user.display_name} hue={profile.user.avatar_hue} src={avatarUrl(profile.user.id, profile.user.avatar_version)} size="lg" />
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="font-heading text-2xl font-bold text-white">
                  {profile.user.display_name}
                </h1>
                {profile.user.can_access_private_space && <OrgVerifiedBadge size="md" />}
                {profile.user.is_admin && (
                  <span className="rounded-full border border-amber-400/35 bg-amber-500/20 px-2.5 py-0.5 text-[11px] font-semibold text-amber-200">
                    管理员
                  </span>
                )}
              </div>
              <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-violet-300/80">
                <span>@{profile.user.username}</span>
                {profile.user.github_login && (
                  <span className="inline-flex items-center gap-1 rounded-full border border-slate-400/25 bg-slate-800/60 px-2 py-0.5 text-[11px] text-slate-200">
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
                  className="inline-flex h-11 cursor-pointer items-center gap-1.5 rounded-xl border border-violet-300/20 bg-[#1B1933] px-3.5 text-xs font-medium text-slate-100 hover:border-violet-400/50"
                >
                  <Settings className="h-4 w-4" aria-hidden="true" />
                  个人配置
                </button>
                <button
                  type="button"
                  onClick={onOpenUpload}
                  className="inline-flex h-10 cursor-pointer items-center gap-1.5 rounded-xl bg-gradient-to-r from-violet-600 to-rose-500 px-4 text-xs font-semibold text-white hover:brightness-110"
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
                className={`inline-flex min-h-11 cursor-pointer items-center gap-1.5 rounded-xl px-4 text-xs font-semibold transition disabled:opacity-60 ${
                  profile.is_following
                    ? 'border border-violet-300/25 bg-[#1D1B36] text-slate-200 hover:border-rose-400/50'
                    : 'bg-gradient-to-r from-violet-600 to-rose-500 text-white hover:brightness-110'
                }`}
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
        <dl className="mt-6 grid grid-cols-2 gap-2 sm:grid-cols-5 sm:gap-3">
          {[
            { label: '发布作品', value: profile.game_count, icon: Plus },
            { label: '累计游玩', value: profile.total_plays, icon: Play },
            { label: '获赞总数', value: profile.total_likes, icon: Heart },
            { label: '关注者', value: profile.follower_count, icon: Users },
            { label: '正在关注', value: profile.following_count, icon: Users },
          ].map((stat) => (
            <div
              key={stat.label}
              className="rounded-2xl border border-violet-300/12 bg-[#0F0F22]/80 px-4 py-3"
            >
              <dt className="text-xs text-slate-400">{stat.label}</dt>
              <dd className="mt-1 font-heading text-xl font-bold text-white font-mono-num">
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
          className={`h-10 cursor-pointer rounded-xl px-4 text-sm font-semibold transition ${
            tab === 'games'
              ? 'bg-violet-600 text-white'
              : 'border border-violet-300/15 bg-[#141326] text-slate-300 hover:text-white'
          }`}
        >
          发布的作品 ({profile.games.length})
        </button>
        <button
          type="button"
          onClick={() => setTab('liked')}
          aria-pressed={tab === 'liked'}
          className={`h-10 cursor-pointer rounded-xl px-4 text-sm font-semibold transition ${
            tab === 'liked'
              ? 'bg-rose-500 text-white'
              : 'border border-violet-300/15 bg-[#141326] text-slate-300 hover:text-white'
          }`}
        >
          赞过的作品 ({profile.liked_games.length})
        </button>
      </div>

      <section className="mt-5">
        {shownList.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-violet-300/18 bg-[#141326]/60 py-14 text-center text-sm text-slate-400">
            {tab === 'games' ? '还没有发布任何作品' : '还没有赞过任何作品'}
          </div>
        ) : (
          <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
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
