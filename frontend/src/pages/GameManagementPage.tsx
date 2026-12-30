import { FileDrop } from '../components/FileDrop';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  ArrowLeft, Bot, CloudUpload, ExternalLink, Gamepad2, ImagePlus, Images,
  NotebookPen, Save, Trash2, Monitor, Smartphone, Film,
} from 'lucide-react';
import {
  AI_SLOP_CATEGORY,
  api,
  formatBytes,
  GAME_UPLOAD_LIMITS_MIB,
  MAX_SCREENSHOTS,
  showcaseUrl,
  type GameSaveProgress,
  type GameStatus,
  type GithubGameRelease,
  type GithubGameRepository,
  type HubEvent,
  type ManagedGame,
  type UserPublic,
} from '../api';
import { GameStatusLabel } from '../components/GameStatusLabel';

const panelClass = 'hub-panel min-w-0';
const sectionHeading = 'flex items-center gap-2 text-lg font-semibold text-white [&>svg]:size-5 [&>svg]:text-violet-300';
const primaryClass = 'hub-btn hub-primary';
const secondaryClass = 'hub-btn';
const inputClass = 'hub-input';
const labelClass = 'grid min-w-0 gap-1.5 text-sm font-medium text-slate-200';
const hintClass = 'text-sm font-normal leading-relaxed text-slate-400';
interface GameManagementPageProps {
  gameKey: string;
  submissionEvent?: string;
  user: UserPublic | null;
  authReady: boolean;
  onNavigate: (path: string) => void;
  onOpenAuth: () => void;
  onSaved: (game: ManagedGame) => void;
  onDeleted: () => void;
}

export function GameManagementPage({
  gameKey, submissionEvent, user, authReady, onNavigate, onOpenAuth, onSaved, onDeleted,
}: GameManagementPageProps) {
  return (
    <main className="mx-auto max-w-5xl px-4 pt-5 pb-16 sm:px-6">
      {!authReady ? (
        <p role="status" className={hintClass}>正在加载…</p>
      ) : !user ? (
        <div className={`${panelClass} p-6`}>
          <h1 className="hub-title mb-4">登录后管理作品</h1>
          <button type="button" onClick={onOpenAuth} className={primaryClass}>登录 / 注册</button>
        </div>
      ) : (
        <GameEditor gameKey={gameKey} submissionEvent={submissionEvent} onNavigate={onNavigate} onSaved={onSaved} onDeleted={onDeleted} />
      )}
    </main>
  );
}

function GameEditor({
  gameKey, submissionEvent, onNavigate, onSaved, onDeleted,
}: Pick<GameManagementPageProps, 'gameKey' | 'submissionEvent' | 'onNavigate' | 'onSaved' | 'onDeleted'>) {
  const [game, setGame] = useState<ManagedGame | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    if (gameKey === 'new') return;
    let active = true;
    api.getMyGame(gameKey)
      .then((saved) => { if (active) setGame(saved); })
      .catch((err: Error) => { if (active) setError(err.message); });
    return () => { active = false; };
  }, [gameKey]);

  return (
    <>
      <button
        type="button"
        onClick={() => onNavigate('/dashboard')}
        className="mb-2 inline-flex min-h-11 items-center gap-2 text-sm text-slate-300 hover:text-violet-200"
      >
        <ArrowLeft className="h-4 w-4" aria-hidden="true" />
        我的看板
      </button>
      <header className="mb-6 flex flex-wrap items-center justify-between gap-4">
        <div className="flex min-w-0 flex-wrap items-center gap-3">
          <h1 className="hub-title min-w-0 wrap-anywhere">
            {game?.title ?? (gameKey === 'new' ? '新建作品' : '管理作品')}
          </h1>
          {game && <GameStatusLabel status={game.status} />}
        </div>
        {game?.status === 'published' && (
          <button type="button" onClick={() => onNavigate(`/play/${game.slug}`)} className={secondaryClass}>
            <ExternalLink className="h-4 w-4" aria-hidden="true" />
            打开作品页
          </button>
        )}
      </header>
      {game && !game.event_only && (
        <GithubReleasePanel
          game={game}
          onChanged={saved => { setGame(saved); onSaved(saved); }}
        />
      )}
      {error ? <p role="alert" className="text-sm text-rose-200">{error}</p> : gameKey === 'new' || game ? (
        <GameForm
          key={game?.updated_at ?? 'new'}
          game={game}
          submissionEvent={submissionEvent}
          onSaved={(saved, eventId) => {
            if (eventId && saved.status === 'published') {
              onNavigate('/events/' + eventId);
              return;
            }
            setGame(saved);
            onSaved(saved);
          }}
          onDeleted={onDeleted}
        />
      ) : (
        <p role="status" className={hintClass}>正在加载作品…</p>
      )}
    </>
  );
}

const repositoryStates: Record<GithubGameRepository['status'], string> = {
  unlinked: '未绑定 GitHub',
  disabled: '站点未启用自动发布',
  ineligible: '暂不符合仓库分配条件',
  pending: '正在分配个人作品仓库',
  invited: '请在 GitHub 接受邀请以获得维护权限。站点会自动发布，无需等待邀请确认。',
  expired: '仓库维护邀请已失效，请联系管理员。',
  ready: '组织私有仓库已就绪',
  restricted: '仅组织成员可查看和维护私有仓库。站点仍会自动同步。',
  conflict: '仓库名称或归属冲突，或维护权限已被收回。请联系管理员确认。',
  failed: '仓库暂不可用，仍可正常上传作品。',
};

const releaseStates: Record<GithubGameRelease['status'], string> = {
  inactive: '当前无需同步',
  pending: '等待自动发布',
  retrying: '正在自动重试',
  published: '已同步至组织私有仓库',
};

function GithubReleasePanel({ game, onChanged }: {
  game: ManagedGame;
  onChanged: (saved: ManagedGame) => void;
}) {
  const [repository, setRepository] = useState<GithubGameRepository | null>(null);
  const [release, setRelease] = useState<GithubGameRelease | null>();
  const repoName = repository?.status === 'restricted' ? null : repository?.full_name;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    let timer: number;
    setRelease(undefined);
    setRepository(null);

    async function load(attempt: number) {
      // A repository lookup failure must not hide the site's rollback action.
      const [repo, result] = await Promise.all([
        api.githubGameRepository().catch(() => null),
        api.githubGameRelease(game.id).catch(() => null),
      ]);
      if (!active) return;
      setRepository(repo);
      setRelease(result);
      const waiting = repo?.status === 'pending' || result?.status === 'pending' || result?.status === 'retrying';
      if (waiting && attempt < 5) {
        timer = window.setTimeout(() => load(attempt + 1), 2000 * 2 ** attempt);
      }
    }

    void load(0);
    return () => { active = false; clearTimeout(timer); };
  }, [game.id, game.updated_at]);

  async function rollback() {
    if (!window.confirm('确定将站内上一版游戏包重新发布为当前版本？')) return;
    setBusy(true);
    setError('');
    try {
      await api.rollbackGameBundle(game.id);
      onChanged(await api.getMyGame(game.id));
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-labelledby="github-release" className={`${panelClass} mb-4 flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-sm`}>
      <div className="min-w-0 space-y-1.5">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <h2 id="github-release" className="font-semibold text-white">GitHub Release</h2>
          <span role="status" className={release?.status === 'published' ? 'text-emerald-300' : 'text-slate-300'}>
            {release ? releaseStates[release.status] : release === null ? '同步状态暂不可用' : '正在读取…'}
          </span>
        </div>
        {repository && <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-slate-400">
          {repoName && <a href={`https://github.com/${repoName}`} target="_blank" rel="noreferrer"
            className="inline-flex max-w-full items-center gap-1.5 break-all text-violet-200 hover:underline">
            {repoName}<ExternalLink size={15} className="shrink-0" aria-hidden />
          </a>}
          <span>{repositoryStates[repository.status]}</span>
          {repository.status === 'unlinked' && <a href="/settings#github-settings" className="text-violet-200 underline">前往个人配置</a>}
        </div>}
        {error && <p role="alert" className="text-rose-200">{error}</p>}
      </div>
      <div className="flex flex-wrap gap-2">
        {repoName && release?.status === 'published' && release.release_url?.startsWith(`https://github.com/${repoName}/releases/`) && (
          <a href={release.release_url} target="_blank" rel="noreferrer" className={secondaryClass}>
            查看 Release<ExternalLink size={16} aria-hidden />
          </a>
        )}
        {release?.can_rollback && <button type="button" className={secondaryClass} disabled={busy} onClick={rollback}>
          {busy ? '正在回滚…' : '回滚上一版'}
        </button>}
      </div>
    </section>
  );
}

function LocalPreview({ file, video = false }: { file: File; video?: boolean }) {
  const [src, setSrc] = useState('');
  useEffect(() => {
    const url = URL.createObjectURL(file);
    setSrc(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);
  if (!src) return null;
  return video
    ? <video controls playsInline preload="metadata" src={src} className="aspect-video w-full rounded-lg bg-black" />
    : <img alt={file.name} src={src} className="aspect-video w-full rounded-lg object-cover" />;
}

function Attachment({ game, kind }: { game: ManagedGame | null; kind: 'android' | 'trailer' }) {
  const [remove, setRemove] = useState(false);
  const [file, setFile] = useState<File>();
  const current = game?.showcase?.[kind];
  const video = kind === 'trailer';
  const label = video ? '预告片' : 'Android 版下载';
  return (
    <div className="min-w-0 space-y-2">
      <FileDrop key={String(remove)} title={label + '（可选）'} icon={video ? Film : Smartphone}
        name={kind + '_file'} accept={video ? '.mp4' : '.apk'} disabled={remove}
        hint={video ? 'MP4 · 最多 ' + GAME_UPLOAD_LIMITS_MIB.trailer + ' MiB' : 'APK · 最多 ' + GAME_UPLOAD_LIMITS_MIB.apk + ' MiB，登录后下载'}
        onSelect={files => setFile(files[0])} />
      {current && <label className="flex items-center gap-2 text-sm text-slate-300">
        <input type="checkbox" name={'remove_' + kind} value="true" checked={remove} onChange={e => {
          setRemove(e.target.checked);
          setFile(undefined);
        }} />
        保存时移除原{label}（{formatBytes(current.size)}）
      </label>}
      {video && !remove && (file ? <LocalPreview file={file} video /> : game && current &&
        <video src={showcaseUrl(game.id, current)} className="aspect-video w-full rounded-lg bg-black" controls playsInline preload="metadata" />)}
    </div>
  );
}

function GameCategory({ game, community }: { game: ManagedGame | null; community: boolean }) {
  const selected = game?.category ?? new URLSearchParams(window.location.search).get('category');
  const slop = selected?.toLowerCase() === AI_SLOP_CATEGORY.toLowerCase();
  // Keep the genre of an existing game when switching the selection back to the main catalogue.
  const standard = game?.category && game.category !== AI_SLOP_CATEGORY ? game.category : 'arcade';
  const choices = [
    { value: standard, icon: Gamepad2, label: community ? '常规作品' : '游戏广场', hint: '常规作品，可接收玩家建议和 Bug 报告。', checked: !slop },
    { value: AI_SLOP_CATEGORY, icon: Bot, label: AI_SLOP_CATEGORY, hint: 'AI 生成的游戏初稿，单独展示，仅收建议。', checked: slop },
  ];

  return (
    <fieldset className="min-w-0">
      <legend className="mb-2 text-sm font-medium text-slate-200">作品分类</legend>
      <div className="grid gap-3 sm:grid-cols-2">
        {choices.map(({ value, icon: Icon, label, hint, checked }) => (
          <label key={value} className="grid cursor-pointer grid-cols-[1fr_auto] content-start items-center gap-x-3 gap-y-1.5 rounded-xl border border-white/15 p-3.5 transition-colors hover:border-violet-300/60 has-checked:border-violet-400 has-checked:bg-violet-400/10">
            <span className="flex items-center gap-2 text-sm font-semibold">
              <Icon className="size-5 text-violet-300" aria-hidden />{label}
            </span>
            <input type="radio" name="category" value={value} defaultChecked={checked} aria-label={label}
              aria-describedby={`category-${value}`} className="size-4 accent-violet-500" />
            <span id={`category-${value}`} className="col-span-2 self-start text-sm leading-6 text-slate-300">{hint}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

function GameForm({ game, onSaved, onDeleted, submissionEvent }: Pick<GameManagementPageProps, 'onDeleted' | 'submissionEvent'> & {
  game: ManagedGame | null;
  onSaved: (game: ManagedGame, eventId?: string) => void;
}) {
  const [status, setStatus] = useState<GameStatus>(submissionEvent ? 'published' : game?.status ?? 'draft');
  const [events, setEvents] = useState<HubEvent[]>();
  const [eventError, setEventError] = useState(false);
  const [eventId, setEventId] = useState(submissionEvent ??
    (game?.event_only || game?.status === 'draft' ? game?.submission_event_id ?? '' : ''));
  useEffect(() => {
    let active = true;
    const load = () => api.listEvents().then(items => {
      if (active) { setEvents(items); setEventError(false); }
    }).catch(() => { if (active) setEventError(true); });
    void load();
    const timer = setInterval(() => { if (!document.hidden) void load(); }, 60_000);
    return () => { active = false; clearInterval(timer); };
  }, []);
  const choices = events?.filter(e => e.joined && e.phase === 'active'
    && (!game || (game.event_only ? game.submission_event_id === e.id : e.kind === 'game_jam' && game.space_tags.includes('normal'))));
  const target = choices?.find(e => e.id === eventId);
  const community = game?.event_only || target?.kind === 'event';
  const [spaceTags, setSpaceTags] = useState<string[]>(
    game?.space_tags?.length ? game.space_tags : ['normal'],
  );
  const [coverFile, setCoverFile] = useState<File | null>(null);
  const [coverPreview, setCoverPreview] = useState<string | null>(null);
  const [removeCover, setRemoveCover] = useState(false);
  const [removeWindows, setRemoveWindows] = useState(false);
  const [shots, setShots] = useState<File[]>([]);
  const [removed, setRemoved] = useState<string[]>([]);
  const savedShots = game?.showcase?.screenshots ?? [];
  const shotCount = savedShots.length - removed.length + shots.length;
  const [selectedMain, setSelectedMain] = useState<File>();
  const nativeOnly = selectedMain ? /\.exe$/i.test(selectedMain.name) : game?.kind === 'windows_exe';
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<GameSaveProgress | null>(null);
  const [error, setError] = useState('');
  const titleInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!coverFile) {
      setCoverPreview(null);
      return;
    }
    const url = URL.createObjectURL(coverFile);
    setCoverPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [coverFile]);

  function suggestTitle(file: File | undefined) {
    const title = titleInput.current;
    if (file && title && !title.value.trim()) {
      title.value = file.name.replace(/\.(html?|zip|exe)$/i, '').replace(/[_-]+/g, ' ').slice(0, 80);
    }
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const data = new FormData(event.currentTarget);
    for (const field of ['game_file', 'windows_file', 'cover_file', 'android_file', 'trailer_file']) {
      const file = data.get(field);
      if (file instanceof File && !file.name) data.delete(field);
    }
    if (shotCount > MAX_SCREENSHOTS) {
      setError(`最多保留 ${MAX_SCREENSHOTS} 张宣传图，请先移除多余的图片。`);
      return;
    }
    for (const file of removed) data.append('remove_screenshot', file);
    for (const file of shots) data.append('screenshot_file', file);
    if (removeCover) data.set('remove_cover', 'true');
    if (removeWindows) data.set('remove_windows', 'true');
    if (eventId && !target && (status === 'published' || !game)) {
      setError('请选择已报名且开放投递的活动。');
      return;
    }
    if (target) {
      data.set('event_id', target.id);
      data.set('event_kind', target.kind);
    }
    data.set('space_tags', target || community ? 'normal' : spaceTags.join(','));
    if (game && data.get('category') === game.category) data.delete('category');
    if (status === 'published' && !game?.kind && !data.has('game_file') && !data.has('windows_file')) {
      setError('发布前请上传网页游戏或独立 Windows EXE。');
      return;
    }

    setBusy(true);
    setError('');
    try {
      const saved = game
        ? await api.updateMyGame(game.id, data, setProgress)
        : await api.uploadGame(data, setProgress);
      onSaved(saved, target?.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存失败');
    } finally {
      setProgress(null);
      setBusy(false);
    }
  }

  async function deleteGame() {
    if (!game || !window.confirm(`确定删除「${game.title}」？删除后无法恢复。`)) return;
    setBusy(true);
    setError('');
    try {
      await api.deleteMyGame(game.id);
      onDeleted();
    } catch (err) {
      setError(err instanceof Error ? err.message : '删除失败');
    } finally {
      setBusy(false);
    }
  }

  const preview = coverPreview ?? (removeCover ? null : game?.cover_url);
  const submitLabel = status === 'draft'
    ? game?.status === 'published' ? '转为草稿' : '保存草稿'
    : eventId ? community ? '投递至活动' : '发布并投递' : game?.status === 'published' ? '保存更新' : '发布作品';
  const progressLabel = progress?.stage === 'preparing' ? '正在压缩 HTML'
    : progress?.stage === 'uploading' ? '正在上传文件' : '正在保存作品';
  const uploadPercent = progress?.stage === 'uploading' ? progress.percent : undefined;

  return (
    <form onSubmit={save}>
      <fieldset disabled={busy} className="grid min-w-0 grid-cols-1 gap-5">
        {eventError && <p role="alert" className="text-sm text-amber-200">无法更新活动列表，请检查网络。系统会自动重试。</p>}
        {(!!choices?.length || eventId || community) && <section className="hub-panel flex min-w-0 flex-wrap items-center gap-4 p-4 sm:p-6">
          <label className="grid w-full min-w-0 gap-2 text-sm font-semibold md:max-w-sm">投递活动
            <select className="hub-input min-w-0" value={eventId} disabled={!!game?.event_only || !events}
              onChange={e => { setEventId(e.target.value); if (e.target.value) setStatus('published'); }}>
              {!game?.event_only && <option value="">不参加活动</option>}
              {eventId && !target && <option value={eventId}>{events ? '当前无法投递' : '正在读取活动…'}</option>}
              {choices?.map(e => <option key={e.id} value={e.id}>{e.title}</option>)}
            </select>
          </label>
          <div className="min-w-0 flex-1 basis-60 space-y-1 text-sm leading-6">
            {target ? <>
              <p className="wrap-anywhere font-semibold text-teal-200">#{target.title}</p>
              <p>{community ? '只在本场活动展示，不进入表空间或 GitHub 同步。' : '发布到表空间并自动投递，活动结束后仍显示活动标签。'}</p>
              <p className={hintClass}>每人一件，重新投递会替换原作。草稿不计入投递。</p>
            </> : eventId || community ? <p className="text-amber-200">{events ? '尚未报名或投递已关闭。' : '正在核对投递资格…'}</p>
              : <p className={hintClass}>选择一场已报名且正在投递的活动，发布时自动提交。</p>}
          </div>
          {eventId && <a href={'/events/' + eventId} className="hub-btn">返回活动</a>}
        </section>}
        <section aria-labelledby="game-metadata" className={`${panelClass} space-y-5 p-4 sm:p-6`}>
          <h2 id="game-metadata" className={sectionHeading}><NotebookPen aria-hidden />作品资料</h2>
          <GameCategory game={game} community={!!community} />
          <div className="grid min-w-0 items-start gap-4 md:grid-cols-2">
            <label className={labelClass}>
              标题
              <input ref={titleInput} name="title" required maxLength={80} defaultValue={game?.title} className={inputClass} />
            </label>
            <label className={labelClass}>
              作品 URL
              <span className="flex items-center gap-2">
                <span aria-hidden="true" className="shrink-0 font-mono text-sm text-violet-200">/play/</span>
                <input
                  name="slug"
                  required={game !== null}
                  maxLength={60}
                  pattern="[a-z0-9]+(?:-[a-z0-9]+)*"
                  placeholder="my-game"
                  defaultValue={game?.slug}
                  aria-describedby="game-url-hint"
                  className={`${inputClass} font-mono`}
                />
              </span>
              <span id="game-url-hint" className={hintClass}>
                使用小写字母、数字及分隔用的短横线。{game ? '修改后旧链接会失效。' : '留空时自动生成。'}
              </span>
            </label>
          </div>
          <label className={labelClass}>
            一句话简介
            <input name="summary" maxLength={200} defaultValue={game?.summary} className={inputClass} />
          </label>
          <label className={labelClass}>
            描述
            <textarea name="description" rows={6} maxLength={4000} defaultValue={game?.description} className={inputClass} />
          </label>
          <details className="rounded-xl border border-white/15" open={!!game?.showcase?.release_version}>
            <summary className="min-h-11 cursor-pointer px-4 py-3 text-sm font-medium text-violet-200 hover:text-white">版本与运行要求（可选）</summary>
            <div className="grid gap-3 px-4 pb-4">
              <label className={labelClass}>版本号
                <input name="release_version" maxLength={40} placeholder="例如 1.2.0" defaultValue={game?.showcase?.release_version} className={inputClass} />
              </label>
              <label className={labelClass}>更新说明
                <textarea name="release_notes" rows={4} maxLength={2000} defaultValue={game?.showcase?.release_notes} className={inputClass} />
              </label>
              <label className={labelClass}>运行要求
                <textarea name="requirements" rows={3} maxLength={1000} placeholder="系统版本、设备要求及各平台联机兼容性" defaultValue={game?.showcase?.requirements} className={inputClass} />
              </label>
              <p className={hintClass}>这些信息在作品页展示。替换或回滚游戏包后，请核对版本说明。</p>
            </div>
          </details>
          <label className={labelClass}>
            标签
            <input name="tags" defaultValue={game?.tags.join(', ')} aria-describedby="game-tags-hint" className={inputClass} />
            <span id="game-tags-hint" className={hintClass}>选填，用逗号分隔，最多 3 个，每个最多 20 字。</span>
          </label>
          {!eventId && !community && <fieldset className="min-w-0 space-y-2.5">
            <legend className="mb-2 text-sm font-medium text-slate-200">可见范围</legend>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                aria-pressed={spaceTags.includes('normal')}
                onClick={() => setSpaceTags(['normal'])}
                className={`inline-flex min-h-11 items-center rounded-lg border px-3 text-sm font-semibold transition-colors ${
                  spaceTags.includes('normal')
                    ? 'border-emerald-400/50 bg-emerald-500/20 text-emerald-100'
                    : 'border-violet-300/20 text-slate-300 hover:border-violet-400/45'
                }`}
              >
                表空间 · Normal
              </button>
              {(['restricted', 'nsfw'] as const).map((tag) => {
                const active = spaceTags.includes(tag);
                return (
                  <button
                    key={tag}
                    type="button"
                    aria-pressed={active}
                    onClick={() => {
                      const privateSet = new Set(spaceTags.filter((t) => t !== 'normal'));
                      if (privateSet.has(tag)) {
                        privateSet.delete(tag);
                      } else {
                        privateSet.add(tag);
                      }
                      const next = Array.from(privateSet);
                      setSpaceTags(next.length > 0 ? next : ['normal']);
                    }}
                    className={`inline-flex min-h-11 items-center rounded-lg border px-3 text-sm font-semibold transition-colors ${
                      active
                        ? tag === 'nsfw'
                          ? 'border-rose-400/55 bg-rose-500/25 text-rose-100'
                          : 'border-amber-400/55 bg-amber-500/20 text-amber-100'
                        : 'border-violet-300/20 text-slate-300 hover:border-violet-400/45'
                    }`}
                  >
                    {tag === 'restricted' ? '里空间 · Restricted' : '里空间 · NSFW / R18'}
                  </button>
                );
              })}
            </div>
            <p className={hintClass}>
              {spaceTags.includes('normal')
                ? '发布后所有访客可见。选择里空间标签可限制访问。'
                : '发布后仅已认证的组织成员可见。两个里空间标签可以同时选择。'}
            </p>
          </fieldset>}
        </section>

        <section aria-labelledby="game-publish" className={`${panelClass} space-y-4 p-4 sm:p-6`}>
          <h2 id="game-publish" className={sectionHeading}><CloudUpload aria-hidden />发布设置</h2>
          <label className={labelClass}>
            发布状态
            <select name="status" value={status} onChange={(e) => setStatus(e.target.value as GameStatus)} aria-describedby="game-status-hint" className={inputClass}>
              <option value="draft">草稿</option>
              <option value="published">已发布</option>
            </select>
            <span id="game-status-hint" className={hintClass}>
              {status === 'draft' ? '草稿仅作者可见。' : '保存后，玩家可以在线试玩或登录下载游戏。'}
              {community ? null : status === 'published' && (eventId || spaceTags.includes('normal')) ? (
                <span className="mt-1 block text-amber-200">
                  站点启用同步且账号已绑定 GitHub 时，网页包、EXE 和 APK 会自动同步至组织私有仓库，仅组织成员可查看。解绑或下架不会删除已同步的版本。
                </span>
              ) : game?.status === 'published' && game.space_tags.includes('normal') &&
                '转为草稿或移入里空间不会删除私有仓库中已同步的版本。'}
            </span>
          </label>
          <FileDrop name="game_file" title={game?.kind ? '更换游戏文件' : '上传游戏文件'} icon={CloudUpload}
            accept=".html,.htm,.zip,.exe" hint="点击或拖入 HTML、ZIP 或独立 EXE · EXE 需包含运行资源"
            onSelect={([file]) => { setSelectedMain(file); suggestTitle(file); }} />
          {game?.kind && <p className={hintClass}>当前文件 · {game.kind === 'windows_exe' ? 'Windows EXE' : game.kind === 'zip_bundle' ? 'ZIP 工程包' : 'HTML 文件'} · {formatBytes(game.file_size_bytes)}</p>}
          <div className={nativeOnly ? '' : 'grid min-w-0 gap-4 md:grid-cols-2'}>
            {!nativeOnly && <div className="min-w-0 space-y-2">
              <FileDrop key={String(removeWindows)} name="windows_file" title="Windows 版下载（可选）"
                accept=".exe" icon={Monitor} hint="EXE · 与网页版一起发布" disabled={removeWindows}
                onSelect={([file]) => suggestTitle(file)} />
              {game?.kind === 'windows_exe' && <p className="text-sm text-amber-200">网页将替换原有 EXE。若要保留 Windows 下载，请在此重新选择 EXE。</p>}
              {game?.windows_entry_file && <label className="flex items-center gap-2 text-sm text-slate-300">
                <input type="checkbox" checked={removeWindows} onChange={e => setRemoveWindows(e.target.checked)} />
                保存时移除 Windows 附件 {game.windows_size_bytes && formatBytes(game.windows_size_bytes)}
              </label>}
            </div>}
            <Attachment game={game} kind="android" />
          </div>
        </section>

        <section className={panelClass + ' space-y-4 p-4 sm:p-6'} aria-labelledby="media-title">
          <h2 id="media-title" className={sectionHeading}><Images aria-hidden />作品展示</h2>
          <div className="grid min-w-0 grid-cols-1 items-start gap-4 lg:grid-cols-3">
            <div className="min-w-0 space-y-2">
              <FileDrop name="cover_file" title={preview ? "更换封面" : "上传封面"} icon={ImagePlus}
                accept=".png,.jpg,.jpeg,.webp,.gif" hint="建议使用 16:9 横图"
                onSelect={([file]) => { setCoverFile(file ?? null); setRemoveCover(false); }}
                preview={preview && <>
                  <img src={preview} alt="游戏封面预览" className="aspect-video w-24 shrink-0 rounded-md object-cover" />
                  <span className="grid min-w-0 gap-1 text-sm">
                    <span className="font-semibold">更换封面</span>
                    <span className="truncate text-xs text-slate-300">{coverFile?.name || '当前封面'}</span>
                  </span>
                </>}
                onRemove={preview ? () => { setCoverFile(null); setRemoveCover(!!game?.cover_url); } : undefined} />
              {removeCover && <button type="button" className="hub-btn w-full" onClick={() => setRemoveCover(false)}>恢复封面</button>}
            </div>
            <Attachment game={game} kind="trailer" />
            <FileDrop multiple title={'宣传图与截图（' + shotCount + ' / ' + MAX_SCREENSHOTS + '）'} icon={Images}
              accept=".png,.jpg,.jpeg,.webp" disabled={shotCount >= MAX_SCREENSHOTS}
              hint={'横图或竖图 · 每张 ≤ ' + GAME_UPLOAD_LIMITS_MIB.screenshot + ' MiB'}
              onSelect={files => {
                if (files.length + shotCount > MAX_SCREENSHOTS) {
                  setError('还可添加 ' + (MAX_SCREENSHOTS - shotCount) + ' 张宣传图，请重新选择。');
                  return;
                }
                setShots([...shots, ...files]);
              }} />
          </div>
          <p className={hintClass}>支持 PNG、JPG 和 WebP，封面也支持 GIF。点击或拖放文件即可添加。</p>
          {(savedShots.length > 0 || shots.length > 0) &&
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                {game && savedShots.map((shot, index) => {
                  const gone = removed.includes(shot.file);
                  return <button key={shot.file} type="button" className="space-y-1 text-sm text-violet-200" onClick={() => {
                    setRemoved(gone ? removed.filter(name => name !== shot.file) : [...removed, shot.file]);
                  }}>
                    <img src={showcaseUrl(game.id, shot)} alt={'宣传图 ' + (index + 1)}
                      className={`aspect-video w-full rounded-lg object-cover ${gone ? 'opacity-30' : ''}`} />
                    {gone ? '撤销移除' : '移除'}
                  </button>;
                })}
                {shots.map((file, index) => <button key={index} type="button" className="min-w-0 space-y-1 text-sm text-violet-200"
                  onClick={() => setShots(shots.filter((_, i) => i !== index))}>
                  <LocalPreview file={file} />取消添加
                </button>)}
            </div>}
        </section>

        <div className="space-y-3">
          <p role="status" className="sr-only">{progress ? progressLabel : ''}</p>
          {progress && (
            <div className="space-y-2 rounded-xl border border-violet-300/20 bg-violet-400/10 px-4 py-3">
              <div className="flex justify-between gap-2 text-sm font-medium text-violet-100">
                <p aria-hidden="true">{progressLabel}</p>
                {uploadPercent !== undefined && <span aria-hidden="true" className="tabular-nums">{uploadPercent}%</span>}
              </div>
              <progress aria-label={progressLabel} max={100} value={uploadPercent} className="block h-2 w-full accent-violet-500" />
            </div>
          )}
          {error && <p role="alert" className="rounded-xl border border-rose-500/35 bg-rose-500/10 px-4 py-3 text-sm text-rose-200">{error}</p>}
          <div className="flex flex-wrap items-center justify-end gap-2">
            {game && (
              <button type="button" onClick={deleteGame} className="hub-btn hub-danger mr-auto">
                <Trash2 className="h-4 w-4" aria-hidden="true" />
                删除作品
              </button>
            )}
            <button type="submit" className={primaryClass} disabled={!!(eventId || community) && !target && (status === 'published' || !game || !events)}>
              <Save className="size-4" aria-hidden />{busy ? '处理中…' : submitLabel}
            </button>
          </div>
        </div>
      </fieldset>
    </form>
  );
}
