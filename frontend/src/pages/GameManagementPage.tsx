import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  ArrowLeft, Bot, CloudUpload, ExternalLink, Gamepad2, ImagePlus, Images,
  NotebookPen, Save, Trash2,
} from 'lucide-react';
import {
  AI_SLOP_CATEGORY,
  api,
  formatBytes,
  type UploadLimits,
  type OrgStatus,
  MAX_SCREENSHOTS,
  showcaseUrl,
  type GameSaveProgress,
  type GameStatus,
  type GithubGameRelease,
  type GithubGameRepository,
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
const fileClass = `${inputClass} cursor-pointer file:mr-3 file:rounded-md file:border-0 file:bg-violet-400/15 file:px-2.5 file:py-1 file:font-medium file:text-violet-200`;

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
    <main className="mx-auto max-w-7xl px-4 pt-5 pb-16 sm:px-6">
      {!authReady ? (
        <p role="status" className={hintClass}>正在加载…</p>
      ) : !user ? (
        <div className={`${panelClass} p-6`}>
          <h1 className="hub-title mb-4">登录后管理作品</h1>
          <button type="button" onClick={onOpenAuth} className={primaryClass}>登录 / 注册</button>
        </div>
      ) : (
        <GameEditor githubLinked={!!user.github_login} gameKey={gameKey} submissionEvent={submissionEvent} onNavigate={onNavigate} onSaved={onSaved} onDeleted={onDeleted} />
      )}
    </main>
  );
}

function GameEditor({
  gameKey, submissionEvent, githubLinked, onNavigate, onSaved, onDeleted,
}: Pick<GameManagementPageProps, 'gameKey' | 'submissionEvent' | 'onNavigate' | 'onSaved' | 'onDeleted'> & { githubLinked: boolean }) {
  const [game, setGame] = useState<ManagedGame | null>(null);
  const [limits, setLimits] = useState<UploadLimits | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    Promise.all([api.uploadLimits(), gameKey === 'new' ? null : api.getMyGame(gameKey)])
      .then(([config, saved]) => { if (active) { setLimits(config); setGame(saved); } })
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
      {submissionEvent && (
        <div className="hub-panel mb-5 flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-sm">
          <p>{game?.status === 'published' && game.space_tags.includes('normal')
            ? '作品已公开，可返回 Game Jam 选择这件作品投稿。'
            : '先将作品发布到表空间，再返回 Game Jam 投稿。'}</p>
          <button type="button" className="hub-btn" onClick={() => onNavigate(`/events/${submissionEvent}`)}>返回活动</button>
        </div>
      )}
      {game && githubLinked && (
        <details className={panelClass + ' mb-4'}>
          <summary className="min-h-11 cursor-pointer px-4 py-3 text-sm font-semibold text-violet-200">从 GitHub 组织公开仓库同步 HTML</summary>
          <div className="border-t border-violet-300/12 p-4">
            <OrgGamePanel key={game.updated_at} game={game} refresh={async published => {
              const saved = await api.getMyGame(game.id);
              setGame(saved);
              if (published) onSaved(saved);
            }} />
          </div>
        </details>
      )}
      {!game && gameKey === 'new' && githubLinked && (
        <p className="mb-4 text-sm text-slate-300">从组织公开仓库同步 HTML 时，请先保存草稿，再选择游戏文件。</p>
      )}
      {game && (
        <GithubReleasePanel
          game={game}
          onChanged={saved => { setGame(saved); onSaved(saved); }}
        />
      )}
      {error ? <p role="alert" className="text-sm text-rose-200">{error}</p> : limits && (gameKey === 'new' || game) ? (
        <GameForm
          limits={limits}
          key={game?.updated_at ?? 'new'}
          game={game}
          onSaved={(saved) => { setGame(saved); onSaved(saved); }}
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

function OrgGamePanel({ game, refresh }: { game: ManagedGame; refresh: (published: boolean) => Promise<void> }) {
  const [status, setStatus] = useState<OrgStatus | null>(null);
  const [entries, setEntries] = useState<string[] | null>(null);
  const [path, setPath] = useState('');
  const [auto, setAuto] = useState(true);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const repo = status?.repository;
  const source = status?.source;
  const current = path === source?.org_path;

  function update(next: OrgStatus) {
    setStatus(next);
    setPath(next.source?.org_path ?? '');
    setAuto(next.source?.auto_sync ?? true);
  }

  useEffect(() => {
    let active = true;
    api.orgStatus(game.id).then(next => { if (active) update(next); })
      .catch((err: Error) => { if (active) setError(err.message); });
    return () => { active = false; };
  }, [game.id]);

  async function run(label: string, action: () => Promise<void>) {
    setBusy(label);
    setError('');
    try {
      await action();
    } catch (err) {
      setError(err instanceof Error ? err.message : '操作失败，请重试');
    } finally {
      setBusy('');
    }
  }

  return (
    <section className="grid min-w-0 gap-3" aria-label="组织仓库">
      {status && !repo && (
        <>
          <p className={hintClass}>每位作者可关联一个 {status.organization} 公开仓库，多款作品可以共用。已有仓库请联系管理员关联。</p>
          {status.can_create && (
            <button className={secondaryClass + ' justify-self-start'} type="button" disabled={!!busy} onClick={() => {
              if (!window.confirm('将在组织下创建一个公开仓库，并邀请你的 GitHub 账号写入。确认创建？')) return;
              void run('正在创建仓库…', async () => {
                try { await api.createOrgRepo(); } finally { update(await api.orgStatus(game.id)); }
              });
            }}>创建我的公开仓库</button>
          )}
        </>
      )}
      {repo && (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
            <a className="break-all text-violet-200 underline" href={'https://github.com/' + repo.full_name}
              target="_blank" rel="noreferrer">{repo.full_name} · {repo.default_branch}</a>
            <button type="button" className={secondaryClass} disabled={!!busy} onClick={() => {
              if (!window.confirm('解除后，关联该组织仓库的所有作品会转为草稿，GitHub 上的文件和权限保留。确认解除？')) return;
              void run('正在解除关联…', async () => {
                await api.detachOrgRepo();
                setEntries(null);
                update(await api.orgStatus(game.id));
                await refresh(false);
              });
            }}>解除关联</button>
          </div>
          {source && (
            <div className="grid gap-1 rounded-lg bg-slate-950/30 p-3 text-sm">
              <span className="break-all">{source.org_path} · <a className="text-violet-200 underline"
                href={'https://github.com/' + repo.full_name + '/commit/' + source.org_commit}
                target="_blank" rel="noreferrer">{source.org_commit.slice(0, 8)}</a></span>
              <span className={hintClass}>
                {game.status === 'draft' ? '草稿暂停同步' : source.auto_sync ? '自动同步已开启' : '自动同步已关闭'}
                {source.checked_at && ' · 上次检查 ' + new Date(source.checked_at).toLocaleString('zh-CN')}
              </span>
              {source.sync_error && <p role="alert" className="text-amber-200">{source.sync_error}。继续使用上一份成功导入的文件。</p>}
            </div>
          )}
          <p className={hintClass}>提交单个 HTML，或选择子目录中的 index.html 一并同步目录资源。首次使用请先接受 GitHub 写入邀请。</p>
          <div className="flex flex-wrap items-end gap-2">
            {entries && entries.length > 0 && (
              <label className={labelClass + ' min-w-0 flex-1'}>游戏入口
                <select className={inputClass} value={path} disabled={!!busy} onChange={event => {
                  const next = event.target.value;
                  setPath(next);
                  setAuto(next === source?.org_path ? source.auto_sync : true);
                }}>
                  <option value="">请选择 HTML</option>
                  {entries.map(file => <option key={file} value={file}>{file}</option>)}
                </select>
              </label>
            )}
            <button className={secondaryClass} type="button" disabled={!!busy} onClick={() => {
              void run('正在读取默认分支…', async () => {
                const list = await api.orgEntries();
                setEntries(list);
                if (!list.includes(path)) {
                  setPath(list.length === 1 ? list[0] : '');
                  setAuto(true);
                }
              });
            }}>{entries ? '刷新文件列表' : '选择游戏文件'}</button>
          </div>
          {entries?.length === 0 && <p className={hintClass}>默认分支中没有可用的 HTML。</p>}
          {path && (
            <div className="flex flex-wrap items-center gap-4">
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={auto} disabled={!!busy} onChange={event => {
                  const enabled = event.target.checked;
                  setAuto(enabled);
                  if (!current || !source) return;
                  void run('正在保存设置…', async () => {
                    try {
                      await api.toggleOrgSync(game.id, enabled);
                      setStatus({ ...status, source: { ...source, auto_sync: enabled } });
                    } catch (err) {
                      setAuto(source.auto_sync);
                      throw err;
                    }
                  });
                }} />随默认分支自动同步
              </label>
              <button className={primaryClass} type="button" disabled={!!busy} onClick={() => {
                if (!window.confirm('拉取 ' + path + ' 并立即发布？当前未保存的表单修改将丢失。')) return;
                void run('正在拉取并校验作品…', async () => {
                  await api.syncOrgGame(game.id, path, auto);
                  await refresh(true);
                });
              }}>{current && game.status === 'published' ? '拉取最新版本' : '导入并发布'}</button>
            </div>
          )}
        </>
      )}
      {busy && <p role="status" className={hintClass}>{busy}</p>}
      {error && <p role="alert" className="text-sm text-rose-200">{error}</p>}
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

function Attachment({ game, kind, limits }: { limits: UploadLimits; game: ManagedGame | null; kind: 'android' | 'trailer' }) {
  const [remove, setRemove] = useState(false);
  const [file, setFile] = useState<File>();
  const current = game?.showcase?.[kind];
  const video = kind === 'trailer';
  const label = video ? '预告片' : 'Android 版下载';
  const input = useRef<HTMLInputElement>(null);
  return (
    <div className="min-w-0 space-y-2">
      <label className={labelClass}>
        {label}（可选）
        <input ref={input} type="file" name={kind + '_file'} accept={video ? '.mp4' : '.apk'}
          className={fileClass} disabled={remove} onChange={e => setFile(e.target.files?.[0])} />
        <span className={hintClass}>{video
          ? `MP4，最大 ${limits.trailer_mib} MiB。建议使用 H.264 视频和 AAC 音频。`
          : `APK，最大 ${limits.apk_mib} MiB。作为网页或 Windows 作品的附件，登录后可下载。`}</span>
      </label>
      {current && <label className="flex items-center gap-2 text-sm text-slate-300">
        <input type="checkbox" name={'remove_' + kind} value="true" checked={remove} onChange={e => {
          setRemove(e.target.checked);
          setFile(undefined);
          if (input.current) input.current.value = '';
        }} />
        保存时移除原{label}（{formatBytes(current.size)}）
      </label>}
      {video && !remove && (file ? <LocalPreview file={file} video /> : game && current &&
        <video src={showcaseUrl(game.id, current)} className="aspect-video w-full rounded-lg bg-black" controls playsInline preload="metadata" />)}
    </div>
  );
}

function GameCategory({ game }: { game: ManagedGame | null }) {
  const selected = game?.category ?? new URLSearchParams(window.location.search).get('category');
  const slop = selected?.toLowerCase() === AI_SLOP_CATEGORY.toLowerCase();
  // Keep the genre of an existing game when switching the selection back to the main catalogue.
  const standard = game?.category && game.category !== AI_SLOP_CATEGORY ? game.category : 'arcade';
  const choices = [
    { value: standard, icon: Gamepad2, label: '游戏广场', hint: '常规作品，可接收玩家建议和 Bug 报告。', checked: !slop },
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

function sizeHint(mib: number | null) {
  return mib === null ? '' : '（最大 ' + mib + ' MiB）';
}

function GameForm({ game, onSaved, onDeleted, limits }: Pick<GameManagementPageProps, 'onSaved' | 'onDeleted'> & {
  game: ManagedGame | null;
  limits: UploadLimits;
}) {
  const [status, setStatus] = useState<GameStatus>(game?.status ?? 'draft');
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
  const windowsInput = useRef<HTMLInputElement>(null);
  const nativeOnly = selectedMain ? /\.exe$/i.test(selectedMain.name) : game?.kind === 'windows_exe';
  const [dragActive, setDragActive] = useState(false);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<GameSaveProgress | null>(null);
  const [error, setError] = useState('');
  const titleInput = useRef<HTMLInputElement>(null);
  const gameInput = useRef<HTMLInputElement>(null);
  const coverInput = useRef<HTMLInputElement>(null);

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
    data.set('space_tags', spaceTags.join(','));
    if (game && data.get('category') === game.category) data.delete('category');
    if (status === 'published' && !game?.kind && !data.has('game_file') && !data.has('windows_file')) {
      setError('发布前请上传网页游戏或独立 Windows EXE。');
      return;
    }

    setBusy(true);
    setError('');
    try {
      const saved = game
        ? await api.updateMyGame(game.id, data, limits, setProgress)
        : await api.uploadGame(data, limits, setProgress);
      onSaved(saved);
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
    : game?.status === 'published' ? '保存更新' : '发布作品';
  const progressLabel = progress?.stage === 'preparing' ? '正在压缩 HTML'
    : progress?.stage === 'uploading' ? '正在上传文件' : '正在保存作品';
  const uploadPercent = progress?.stage === 'uploading' ? progress.percent : undefined;

  return (
    <form onSubmit={save}>
      <fieldset disabled={busy} className="grid min-w-0 items-start gap-5 lg:grid-cols-[minmax(0,5fr)_minmax(0,3fr)]">
        <section aria-labelledby="game-metadata" className={`${panelClass} space-y-5 p-4 sm:p-6`}>
          <h2 id="game-metadata" className={sectionHeading}><NotebookPen aria-hidden />作品资料</h2>
          <GameCategory game={game} />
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
          <fieldset className="min-w-0 space-y-2.5">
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
          </fieldset>
        </section>

        <div className="min-w-0 space-y-5">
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
                {status === 'published' && spaceTags.includes('normal') ? (
                  <span className="mt-1 block text-amber-200">
                    站点启用同步且账号已绑定 GitHub 时，网页包、EXE 和 APK 会自动同步至组织私有仓库，仅组织成员可查看。解绑或下架不会删除已同步的版本。
                  </span>
                ) : game?.status === 'published' && game.space_tags.includes('normal') &&
                  '转为草稿或移入里空间不会删除私有仓库中已同步的版本。'}
              </span>
            </label>
            <label
              data-dragging={dragActive}
              className={`${labelClass} rounded-xl border border-dashed border-violet-300/35 bg-violet-400/5 p-3.5 transition-colors hover:border-violet-300/70 data-[dragging=true]:bg-violet-500/20 data-[dragging=true]:ring-2 data-[dragging=true]:ring-violet-400`}
              onDragOver={(e) => {
                e.preventDefault();
                if (!busy) setDragActive(true);
              }}
              onDragLeave={() => setDragActive(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragActive(false);
                const file = e.dataTransfer.files[0];
                if (busy || !file || !gameInput.current) return;
                const selection = new DataTransfer();
                selection.items.add(file);
                gameInput.current.files = selection.files;
                setSelectedMain(file);
                suggestTitle(file);
              }}
            >
              游戏文件
              {game?.kind && (
                <span className={hintClass}>
                  当前为 {game.kind === 'windows_exe' ? 'Windows EXE' : game.kind === 'zip_bundle' ? 'ZIP 工程包' : 'HTML 文件'} · {formatBytes(game.file_size_bytes)}
                </span>
              )}
              <input ref={gameInput} type="file" name="game_file" accept=".html,.htm,.zip,.exe" aria-describedby="game-file-hint" className={fileClass}
                onChange={e => { setSelectedMain(e.target.files?.[0]); suggestTitle(e.target.files?.[0]); }} />
              <span id="game-file-hint" className={hintClass}>
                选择或拖入 HTML{sizeHint(limits.html_mib)}、ZIP{sizeHint(limits.zip_mib)} 或独立 EXE{sizeHint(limits.exe_mib)}。ZIP 解压后最多 {limits.unpacked_mib} MiB、{limits.zip_files} 个文件。EXE 需包含运行资源。
              </span>
            </label>
            {!nativeOnly && <label className={labelClass}>
              Windows 版下载（可选）
              {game?.kind === 'windows_exe' && <span className="text-sm text-amber-200">网页将替换原有 EXE。若要保留 Windows 下载，请在此重新选择 EXE。</span>}
              {game?.windows_size_bytes && <span className={hintClass}>当前 EXE · {formatBytes(game.windows_size_bytes)} · 选择新文件可替换</span>}
              <input ref={windowsInput} name="windows_file" type="file" accept=".exe" className={fileClass}
                disabled={removeWindows} onChange={e => suggestTitle(e.target.files?.[0])} />
              <span className={hintClass}>同一作品页可同时试玩网页版和下载 EXE{sizeHint(limits.exe_mib)}。仅提供 EXE 时发布为独立 Windows 游戏。</span>
            </label>}
            {game?.windows_entry_file && <label className="flex items-center gap-2 text-sm text-slate-300">
              <input type="checkbox" checked={removeWindows} onChange={e => {
                setRemoveWindows(e.target.checked);
                if (windowsInput.current) windowsInput.current.value = '';
              }} />
              保存时移除 Windows 附件
            </label>}
            <Attachment game={game} limits={limits} kind="android" />
          </section>

          <section aria-labelledby="game-cover" className={`${panelClass} space-y-4 p-4 sm:p-6`}>
            <h2 id="game-cover" className={sectionHeading}><ImagePlus aria-hidden />封面</h2>
            <div className="flex aspect-video items-center justify-center overflow-hidden rounded-xl border border-white/10 bg-(--color-background)">
              {preview ? (
                <img src={preview} alt="游戏封面预览" className="h-full w-full object-cover" />
              ) : (
                <span className="text-sm text-slate-400">建议使用 16:9 横图</span>
              )}
            </div>
            <label className={labelClass}>
              上传封面
              <input
                ref={coverInput}
                type="file"
                name="cover_file"
                accept=".png,.jpg,.jpeg,.webp,.gif"
                aria-describedby="game-cover-hint"
                className={fileClass}
                onChange={(e) => {
                  setCoverFile(e.target.files?.[0] ?? null);
                  setRemoveCover(false);
                }}
              />
              <span id="game-cover-hint" className={hintClass}>支持 PNG、JPG、WebP 或 GIF{sizeHint(limits.cover_mib)}。</span>
            </label>
            {(preview || removeCover) && (
              <button type="button" className={secondaryClass} onClick={() => {
                if (coverInput.current) coverInput.current.value = '';
                setCoverFile(null);
                setRemoveCover(!removeCover && Boolean(game?.cover_url));
              }}>
                {removeCover ? '恢复封面' : '移除封面'}
              </button>
            )}
          </section>
        </div>

        <section className={`${panelClass} min-w-0 space-y-4 p-4 sm:p-6 lg:col-span-2`} aria-labelledby="media-title">
          <h2 id="media-title" className={sectionHeading}><Images aria-hidden />作品展示</h2>
          <div className="grid min-w-0 gap-6 md:grid-cols-[2fr_3fr]">
            <Attachment game={game} limits={limits} kind="trailer" />
            <div className="min-w-0 space-y-3">
              <label className={labelClass}>宣传图与实机截图（{shotCount} / {MAX_SCREENSHOTS}）
                <input type="file" multiple accept=".png,.jpg,.jpeg,.webp" className={fileClass}
                  disabled={shotCount >= MAX_SCREENSHOTS}
                  onChange={e => {
                    const files = Array.from(e.target.files ?? []);
                    e.target.value = '';
                    if (files.length + shotCount > MAX_SCREENSHOTS) {
                      setError(`还可添加 ${MAX_SCREENSHOTS - shotCount} 张宣传图，请重新选择。`);
                      return;
                    }
                    setError('');
                    setShots([...shots, ...files]);
                  }} />
                <span className={hintClass}>PNG、JPG 或 WebP，每张最大 {limits.screenshot_mib} MiB。新图按选择顺序排在已有图片后。</span>
              </label>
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
              </div>
            </div>
          </div>
        </section>

        <div className="space-y-3 lg:col-span-2">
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
            <button type="submit" className={primaryClass}>
              <Save className="size-4" aria-hidden />{busy ? '处理中…' : submitLabel}
            </button>
          </div>
        </div>
      </fieldset>
    </form>
  );
}
