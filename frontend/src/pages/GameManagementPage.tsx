import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ArrowLeft, ExternalLink, ImagePlus, Trash2 } from 'lucide-react';
import {
  api,
  formatBytes,
  GAME_UPLOAD_LIMITS_MIB,
  MAX_SCREENSHOTS,
  showcaseUrl,
  type GameBundleVersions,
  type GameSaveProgress,
  type GameStatus,
  type GithubGameRepository,
  type GithubReleaseAsset,
  type ManagedGame,
  type UserPublic,
} from '../api';
import { GameStatusLabel } from '../components/GameStatusLabel';

const panelClass = 'rounded-2xl border border-violet-300/18 bg-[#151428]';
const actionClass = 'inline-flex min-h-11 cursor-pointer items-center justify-center gap-2 rounded-xl px-4 text-sm font-semibold transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-violet-400 disabled:cursor-not-allowed disabled:opacity-50';
const primaryClass = `${actionClass} bg-violet-600 text-white hover:bg-violet-700`;
const secondaryClass = `${actionClass} border border-violet-300/25 bg-[#141326] text-slate-100 hover:border-violet-400/60`;
const inputClass = 'min-h-11 w-full min-w-0 rounded-xl border border-violet-300/25 bg-[#0D0D1D] px-3 py-2 text-base text-slate-100 focus:border-violet-400 focus:outline-none focus:ring-2 focus:ring-violet-500/35 sm:text-sm';
const labelClass = 'grid min-w-0 gap-1.5 text-sm font-medium text-slate-200';
const hintClass = 'text-sm font-normal leading-relaxed text-slate-400';
const fileClass = `${inputClass} cursor-pointer file:mr-3 file:rounded-md file:border-0 file:bg-violet-400/15 file:px-2.5 file:py-1 file:font-medium file:text-violet-200`;

interface GameManagementPageProps {
  gameKey: string;
  user: UserPublic | null;
  authReady: boolean;
  onNavigate: (path: string) => void;
  onOpenAuth: () => void;
  onSaved: (game: ManagedGame) => void;
  onDeleted: () => void;
}

export function GameManagementPage({
  gameKey, user, authReady, onNavigate, onOpenAuth, onSaved, onDeleted,
}: GameManagementPageProps) {
  return (
    <main className="mx-auto max-w-6xl px-4 py-6 sm:px-6 sm:py-8">
      {!authReady ? (
        <p role="status" className={hintClass}>正在加载…</p>
      ) : !user ? (
        <div className={`${panelClass} p-6`}>
          <h1 className="mb-4 font-heading text-2xl font-bold text-white">登录后管理作品</h1>
          <button type="button" onClick={onOpenAuth} className={primaryClass}>登录 / 注册</button>
        </div>
      ) : (
        <GameEditor gameKey={gameKey} githubLinked={!!user.github_login} onNavigate={onNavigate} onSaved={onSaved} onDeleted={onDeleted} />
      )}
    </main>
  );
}

function GameEditor({
  gameKey, githubLinked, onNavigate, onSaved, onDeleted,
}: Pick<GameManagementPageProps, 'onNavigate' | 'onSaved' | 'onDeleted'> & { gameKey: string; githubLinked: boolean }) {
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
        className={`${actionClass} mb-2 -ml-4 text-violet-200 hover:bg-violet-400/10`}
      >
        <ArrowLeft className="h-4 w-4" aria-hidden="true" />
        我的看板
      </button>
      <header className="mb-6 flex flex-wrap items-center justify-between gap-4">
        <div className="flex min-w-0 flex-wrap items-center gap-3">
          <h1 className="min-w-0 break-words font-heading text-3xl font-bold tracking-tight text-white">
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
      {game ? (
        <GithubReleasePanel
          game={game}
          githubLinked={githubLinked}
          onChanged={(saved, published) => {
            setGame(saved);
            if (published) onSaved(saved);
          }}
        />
      ) : gameKey === 'new' && (
        <p className={`${hintClass} mb-4`}>从 GitHub 发布的作品可以先保存为草稿，再导入 Release 附件。</p>
      )}
      {error ? <p role="alert" className="text-sm text-rose-200">{error}</p> : gameKey === 'new' || game ? (
        <GameForm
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

function GithubReleasePanel({ game, githubLinked, onChanged }: {
  game: ManagedGame;
  githubLinked: boolean;
  onChanged: (saved: ManagedGame, published: boolean) => void;
}) {
  const [repository, setRepository] = useState<GithubGameRepository | null>(null);
  const [versions, setVersions] = useState<GameBundleVersions | null>(null);
  const [repoInput, setRepoInput] = useState('');
  const [tag, setTag] = useState('');
  const [assets, setAssets] = useState<GithubReleaseAsset[] | null>(null);
  const [assetId, setAssetId] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');

  useEffect(() => {
    let active = true;
    Promise.all([api.githubGameRepository(), api.gameBundleVersions(game.id)])
      .then(([binding, bundles]) => {
        if (active) { setRepository(binding); setVersions(bundles); }
      })
      .catch((err: Error) => { if (active) setError(err.message); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [game.id, game.updated_at]);

  async function run(label: string, action: () => Promise<void>) {
    setBusy(label);
    setError('');
    setMessage('');
    try {
      await action();
    } catch (err) {
      setError(err instanceof Error ? err.message : '操作失败，请重试');
    } finally {
      setBusy('');
    }
  }

  async function refresh(published: boolean) {
    const saved = await api.getMyGame(game.id);
    onChanged(saved, published);
    setVersions(await api.gameBundleVersions(game.id));
  }

  function clearAssets() {
    setAssets(null);
    setAssetId('');
  }

  return (
    <details className={`${panelClass} mb-4`}>
      <summary className="cursor-pointer rounded-xl px-4 py-3 text-sm font-semibold text-violet-200 focus-visible:outline-2 focus-visible:outline-violet-400">
        从 GitHub 导入 Release
      </summary>
      <div className="grid gap-4 border-t border-violet-300/12 p-4" aria-busy={!!busy || loading}>
        {!githubLinked ? (
          <p className={hintClass}>先在账号设置中绑定 GitHub，再添加自己的公开作品仓库。</p>
        ) : loading ? (
          <p role="status" className={hintClass}>正在读取作品仓库…</p>
        ) : (
          <>
            {repository && (
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="min-w-0 break-words text-sm text-slate-200">
                  <a href={`https://github.com/${repository.full_name}`} target="_blank" rel="noreferrer" className="text-violet-200 underline">{repository.full_name}</a>
                  {!repository.available && ' · 仓库不可用'}
                </p>
                <button type="button" className={secondaryClass} disabled={!!busy} onClick={() => {
                  if (!window.confirm('解绑后，从这个仓库导入的已发布作品会转为草稿。确定解绑？')) return;
                  void run('正在解绑…', async () => {
                    await api.unbindGithubGameRepository();
                    setRepository(null);
                    clearAssets();
                    await refresh(false);
                    setMessage('已解除作品仓库绑定');
                  });
                }}>解绑仓库</button>
              </div>
            )}
            {!repository?.available ? (
              <form className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end" onSubmit={(event) => {
                event.preventDefault();
                void run('正在核对仓库归属…', async () => {
                  setRepository(await api.bindGithubGameRepository(repoInput));
                  clearAssets();
                  setMessage('已绑定作品仓库');
                });
              }}>
                <label className={labelClass}>
                  个人公开仓库
                  <input className={inputClass} placeholder="owner/repo" value={repoInput} required onChange={(event) => setRepoInput(event.target.value)} />
                </label>
                <button type="submit" className={secondaryClass} disabled={!!busy}>{repository ? '重新核验' : '绑定仓库'}</button>
              </form>
            ) : (
              <>
                <form className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end" onSubmit={(event) => {
                  event.preventDefault();
                  clearAssets();
                  void run('正在查询 Release…', async () => {
                    const matches = await api.githubReleaseAssets(tag.trim());
                    setAssets(matches);
                    if (matches.length === 1) setAssetId(String(matches[0].id));
                  });
                }}>
                  <label className={labelClass}>
                    Release 标签
                    <input className={inputClass} placeholder="例如 neon-drift-v1.0.0" value={tag} required maxLength={255} disabled={!!busy} onChange={(event) => { setTag(event.target.value); clearAssets(); }} />
                  </label>
                  <button type="submit" className={secondaryClass} disabled={!!busy}>查找附件</button>
                </form>
                {assets && (assets.length === 0 ? (
                  <p role="status" className={hintClass}>这个 Release 没有符合 60 MiB 上限的 ZIP 附件。</p>
                ) : (
                  <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
                    <label className={labelClass}>
                      可试玩的 ZIP 附件
                      <select className={inputClass} value={assetId} disabled={!!busy} onChange={(event) => setAssetId(event.target.value)}>
                        <option value="">选择附件</option>
                        {assets.map((asset) => <option key={asset.id} value={asset.id}>{asset.name} · {formatBytes(asset.size)}</option>)}
                      </select>
                    </label>
                    <button type="button" className={primaryClass} disabled={!!busy || !assetId} onClick={() => {
                      void run('正在下载并校验作品…', async () => {
                        await api.importGithubRelease(game.id, Number(assetId));
                        await refresh(true);
                        setMessage('Release 已发布');
                      });
                    }}>导入并发布</button>
                  </div>
                ))}
              </>
            )}
          </>
        )}
        {versions?.current?.asset_name && <p className={`${hintClass} break-words`}>当前附件 · {versions.current.asset_name}</p>}
        {versions?.previous && (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className={`${hintClass} min-w-0 break-words`}>上一版 · {versions.previous.asset_name ?? '手动上传的作品包'}</p>
            <button type="button" className={secondaryClass} disabled={!!busy} onClick={() => {
              if (!window.confirm('确定将上一版重新发布为当前版本？')) return;
              void run('正在回滚…', async () => {
                await api.rollbackGameBundle(game.id);
                await refresh(true);
                setMessage('已发布上一版');
              });
            }}>回滚上一版</button>
          </div>
        )}
        {error && <p role="alert" className="text-sm text-rose-200">{error}</p>}
        {(busy || message) && <p role="status" className={hintClass}>{busy || message}</p>}
      </div>
    </details>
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
  const input = useRef<HTMLInputElement>(null);
  return (
    <div className="min-w-0 space-y-2">
      <label className={labelClass}>
        {label}（可选）
        <input ref={input} type="file" name={kind + '_file'} accept={video ? '.mp4' : '.apk'}
          className={fileClass} disabled={remove} onChange={e => setFile(e.target.files?.[0])} />
        <span className={hintClass}>{video
          ? `MP4，最大 ${GAME_UPLOAD_LIMITS_MIB.trailer} MiB。建议使用 H.264 视频和 AAC 音频。`
          : `APK，最大 ${GAME_UPLOAD_LIMITS_MIB.apk} MiB。作为网页或 Windows 作品的附件，登录后可下载。`}</span>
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

function GameForm({ game, onSaved, onDeleted }: Pick<GameManagementPageProps, 'onSaved' | 'onDeleted'> & {
  game: ManagedGame | null;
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
      <fieldset disabled={busy} className="grid min-w-0 gap-5 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <section aria-labelledby="game-metadata" className={`${panelClass} space-y-5 p-4 sm:p-6`}>
          <h2 id="game-metadata" className="font-heading text-lg font-semibold text-white">作品资料</h2>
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
          <details className="rounded-xl border border-violet-300/15 p-4" open={!!game?.showcase?.release_version}>
            <summary className="cursor-pointer text-sm font-medium text-violet-200">版本与运行要求（可选）</summary>
            <div className="mt-4 grid gap-3">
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
          <fieldset className="space-y-2.5 rounded-xl border border-violet-300/15 bg-[#0D0D1D] p-3.5">
            <legend className="px-1 text-sm font-medium text-slate-200">空间分级标签</legend>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                aria-pressed={spaceTags.includes('normal')}
                onClick={() => setSpaceTags(['normal'])}
                className={`inline-flex min-h-9 cursor-pointer items-center rounded-lg border px-3 text-xs font-semibold transition ${
                  spaceTags.includes('normal')
                    ? 'border-emerald-400/50 bg-emerald-500/20 text-emerald-100'
                    : 'border-violet-300/20 text-slate-300 hover:border-violet-400/45'
                }`}
              >
                Normal（表空间 · 所有人可见）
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
                    className={`inline-flex min-h-9 cursor-pointer items-center rounded-lg border px-3 text-xs font-semibold transition ${
                      active
                        ? tag === 'nsfw'
                          ? 'border-rose-400/55 bg-rose-500/25 text-rose-100'
                          : 'border-amber-400/55 bg-amber-500/20 text-amber-100'
                        : 'border-violet-300/20 text-slate-300 hover:border-violet-400/45'
                    }`}
                  >
                    {tag === 'restricted' ? 'Restricted（里空间）' : 'NSFW / R18（里空间）'}
                  </button>
                );
              })}
            </div>
            <p className={hintClass}>
              {spaceTags.includes('normal')
                ? '当前为表空间（normal），所有访问者均可在广场看到并游玩。Normal 与 Restricted / NSFW 互斥，点击里空间标签将自动替换。'
                : '当前为里空间作品（可同时勾选 Restricted 与 NSFW，与 Normal 互斥），在广场中仅已验证组织成员可见；已发布作品可随时切换回 Normal。'}
            </p>
          </fieldset>
        </section>

        <div className="min-w-0 space-y-5">
          <section aria-labelledby="game-publish" className={`${panelClass} space-y-4 p-4 sm:p-6`}>
            <h2 id="game-publish" className="font-heading text-lg font-semibold text-white">发布设置</h2>
            <label className={labelClass}>
              发布状态
              <select name="status" value={status} onChange={(e) => setStatus(e.target.value as GameStatus)} aria-describedby="game-status-hint" className={inputClass}>
                <option value="draft">草稿</option>
                <option value="published">已发布</option>
              </select>
              <span id="game-status-hint" className={hintClass}>
                {status === 'draft' ? '草稿仅作者可见。' : '保存后，玩家可以试玩网页游戏或登录下载 Windows 游戏。'}
              </span>
            </label>
            <label
              data-dragging={dragActive}
              className={`${labelClass} rounded-xl data-[dragging=true]:ring-2 data-[dragging=true]:ring-violet-400`}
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
                选择或拖入文件。HTML 最大 {GAME_UPLOAD_LIMITS_MIB.html} MiB，ZIP 和独立 EXE 最大 {GAME_UPLOAD_LIMITS_MIB.zip} MiB。EXE 需自带运行资源，发布后登录可下载。
              </span>
            </label>
            {!nativeOnly && <label className={labelClass}>
              Windows 版下载（可选）
              {game?.kind === 'windows_exe' && <span className="text-sm text-amber-200">网页将替换原有 EXE。若要保留 Windows 下载，请在此重新选择 EXE。</span>}
              {game?.windows_size_bytes && <span className={hintClass}>当前 EXE · {formatBytes(game.windows_size_bytes)} · 选择新文件可替换</span>}
              <input ref={windowsInput} name="windows_file" type="file" accept=".exe" className={fileClass}
                disabled={removeWindows} onChange={e => suggestTitle(e.target.files?.[0])} />
              <span className={hintClass}>同一作品页可同时试玩网页版和下载 EXE。最大 {GAME_UPLOAD_LIMITS_MIB.exe} MiB，仅提供 EXE 时发布为独立 Windows 游戏。</span>
            </label>}
            {game?.windows_entry_file && <label className="flex items-center gap-2 text-sm text-slate-300">
              <input type="checkbox" checked={removeWindows} onChange={e => {
                setRemoveWindows(e.target.checked);
                if (windowsInput.current) windowsInput.current.value = '';
              }} />
              保存时移除 Windows 附件
            </label>}
            <Attachment game={game} kind="android" />
          </section>

          <section aria-labelledby="game-cover" className={`${panelClass} space-y-4 p-4 sm:p-6`}>
            <h2 id="game-cover" className="font-heading text-lg font-semibold text-white">封面</h2>
            <div className="flex aspect-video items-center justify-center overflow-hidden rounded-xl border border-violet-300/18 bg-[#0D0D1D]">
              {preview ? (
                <img src={preview} alt="游戏封面预览" className="h-full w-full object-cover" />
              ) : (
                <ImagePlus className="h-8 w-8 text-violet-300/70" aria-hidden="true" />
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
              <span id="game-cover-hint" className={hintClass}>PNG、JPG、WebP 或 GIF，最大 {GAME_UPLOAD_LIMITS_MIB.cover} MiB。</span>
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
          <h2 id="media-title" className="font-heading text-lg font-semibold text-white">作品展示</h2>
          <div className="grid min-w-0 gap-6 md:grid-cols-[2fr_3fr]">
            <Attachment game={game} kind="trailer" />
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
                <span className={hintClass}>PNG、JPG 或 WebP，每张最大 {GAME_UPLOAD_LIMITS_MIB.screenshot} MiB。新图按选择顺序排在已有图片后。</span>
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
              <button type="button" onClick={deleteGame} className={`${actionClass} mr-auto text-rose-200 hover:bg-rose-500/15`}>
                <Trash2 className="h-4 w-4" aria-hidden="true" />
                删除作品
              </button>
            )}
            <button type="submit" className={primaryClass}>{busy ? '处理中…' : submitLabel}</button>
          </div>
        </div>
      </fieldset>
    </form>
  );
}
