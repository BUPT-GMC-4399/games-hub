import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ArrowLeft, ChevronRight, ExternalLink, Gamepad2, ImagePlus, Plus, Trash2 } from 'lucide-react';
import {
  api,
  CATEGORIES,
  formatBytes,
  formatRelativeTime,
  GAME_UPLOAD_LIMITS_MIB,
  type GameBundleVersions,
  type GameSaveProgress,
  type GameStatus,
  type GithubGameRepository,
  type GithubReleaseAsset,
  type ManagedGame,
  type ManagedGameCard,
  type UserPublic,
} from '../api';

const gamesPath = '/manage/games';
const panelClass = 'rounded-2xl border border-violet-300/18 bg-[#151428]';
const actionClass = 'inline-flex min-h-11 cursor-pointer items-center justify-center gap-2 rounded-xl px-4 text-sm font-semibold transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-violet-400 disabled:cursor-not-allowed disabled:opacity-50';
const primaryClass = `${actionClass} bg-violet-600 text-white hover:bg-violet-700`;
const secondaryClass = `${actionClass} border border-violet-300/25 bg-[#141326] text-slate-100 hover:border-violet-400/60`;
const inputClass = 'min-h-11 w-full min-w-0 rounded-xl border border-violet-300/25 bg-[#0D0D1D] px-3 py-2 text-base text-slate-100 focus:border-violet-400 focus:outline-none focus:ring-2 focus:ring-violet-500/35 sm:text-sm';
const labelClass = 'grid min-w-0 gap-1.5 text-sm font-medium text-slate-200';
const hintClass = 'text-sm font-normal leading-relaxed text-slate-400';
const fileClass = `${inputClass} cursor-pointer file:mr-3 file:rounded-md file:border-0 file:bg-violet-400/15 file:px-2.5 file:py-1 file:font-medium file:text-violet-200`;

interface GameManagementPageProps {
  gameKey?: string;
  user: UserPublic | null;
  authReady: boolean;
  onNavigate: (path: string) => void;
  onOpenAuth: () => void;
  onSaved: (game: ManagedGame) => void;
  onDeleted: () => void;
}

function GameStatusLabel({ status }: { status: GameStatus }) {
  return (
    <span className={`inline-flex w-fit shrink-0 rounded-full border px-2.5 py-1 text-xs font-medium ${
      status === 'published'
        ? 'border-emerald-400/30 bg-emerald-400/10 text-emerald-200'
        : 'border-amber-400/30 bg-amber-400/10 text-amber-200'
    }`}>
      {status === 'published' ? '已发布' : '草稿'}
    </span>
  );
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
      ) : gameKey ? (
        <GameEditor gameKey={gameKey} githubLinked={!!user.github_login} onNavigate={onNavigate} onSaved={onSaved} onDeleted={onDeleted} />
      ) : (
        <MyGames onNavigate={onNavigate} />
      )}
    </main>
  );
}

function MyGames({ onNavigate }: Pick<GameManagementPageProps, 'onNavigate'>) {
  const [games, setGames] = useState<ManagedGameCard[] | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    api.listMyGames()
      .then((items) => { if (active) setGames(items); })
      .catch((err: Error) => { if (active) setError(err.message); });
    return () => { active = false; };
  }, []);

  return (
    <>
      <header className="mb-6 flex flex-wrap items-center justify-between gap-4">
        <h1 className="font-heading text-3xl font-bold tracking-tight text-white">我的作品</h1>
        <button type="button" onClick={() => onNavigate(`${gamesPath}/new`)} className={primaryClass}>
          <Plus className="h-4 w-4" aria-hidden="true" />
          新建作品
        </button>
      </header>
      {error ? <p role="alert" className="text-sm text-rose-200">{error}</p> : !games ? (
        <p role="status" className={hintClass}>正在加载作品…</p>
      ) : games.length === 0 ? (
        <p className={`${panelClass} px-5 py-10 text-center text-sm text-slate-300`}>
          还没有作品。点击「新建作品」开始。
        </p>
      ) : (
        <ul className={`${panelClass} divide-y divide-violet-300/12`}>
          {games.map((game) => (
            <li key={game.id}>
              <button
                type="button"
                aria-label={`管理 ${game.title}`}
                onClick={() => onNavigate(`${gamesPath}/${game.id}`)}
                className="flex w-full cursor-pointer items-center gap-3 rounded-xl p-3 text-left transition hover:bg-violet-400/10 focus-visible:outline-2 focus-visible:outline-violet-400 sm:gap-4 sm:p-4"
              >
                <span className="hidden h-12 w-16 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-violet-400/10 text-violet-300 min-[360px]:flex sm:h-14 sm:w-24">
                  {game.cover_url ? (
                    <img src={game.cover_url} alt="" loading="lazy" className="h-full w-full object-cover" />
                  ) : (
                    <Gamepad2 className="h-5 w-5" aria-hidden="true" />
                  )}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block line-clamp-2 font-semibold text-white">{game.title}</span>
                  <span className="mt-1 block truncate text-sm text-slate-400">/play/{game.slug}</span>
                </span>
                <GameStatusLabel status={game.status} />
                <span className="hidden w-28 text-right text-sm text-slate-400 sm:block">
                  {formatRelativeTime(game.updated_at)}
                </span>
                <ChevronRight className="h-4 w-4 shrink-0 text-violet-300" aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </>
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
        onClick={() => onNavigate(gamesPath)}
        className={`${actionClass} mb-2 -ml-4 text-violet-200 hover:bg-violet-400/10`}
      >
        <ArrowLeft className="h-4 w-4" aria-hidden="true" />
        我的作品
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

function GameForm({ game, onSaved, onDeleted }: Pick<GameManagementPageProps, 'onSaved' | 'onDeleted'> & {
  game: ManagedGame | null;
}) {
  const [status, setStatus] = useState<GameStatus>(game?.status ?? 'draft');
  const [coverFile, setCoverFile] = useState<File | null>(null);
  const [coverPreview, setCoverPreview] = useState<string | null>(null);
  const [removeCover, setRemoveCover] = useState(false);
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
      title.value = file.name.replace(/\.(html?|zip)$/i, '').replace(/[_-]+/g, ' ').slice(0, 80);
    }
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const data = new FormData(event.currentTarget);
    for (const field of ['game_file', 'cover_file']) {
      const file = data.get(field);
      if (file instanceof File && !file.name) data.delete(field);
    }
    if (removeCover) data.set('remove_cover', 'true');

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
          <div className="grid gap-5 sm:grid-cols-[minmax(0,1fr)_10rem]">
            <label className={labelClass}>
              自定义标签
              <input name="tags" defaultValue={game?.tags.join(', ')} aria-describedby="game-tags-hint" className={inputClass} />
              <span id="game-tags-hint" className={hintClass}>用逗号分隔，最多 6 个，每个最多 20 字。</span>
            </label>
            <label className={`${labelClass} self-start`}>
              分类
              <select name="category" defaultValue={game?.category ?? 'arcade'} className={inputClass}>
                {CATEGORIES.filter(({ id }) => id !== 'all').map(({ id, label }) => (
                  <option key={id} value={id}>{label}</option>
                ))}
              </select>
            </label>
          </div>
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
                {status === 'draft' ? '草稿仅作者可见。' : '保存后，其他用户可以打开并试玩。'}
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
                suggestTitle(file);
              }}
            >
              游戏文件
              {game?.kind && (
                <span className={hintClass}>
                  当前为 {game.kind === 'zip_bundle' ? 'ZIP 工程包' : 'HTML 文件'} · {formatBytes(game.file_size_bytes)}
                </span>
              )}
              <input ref={gameInput} type="file" name="game_file" accept=".html,.htm,.zip" required={status === 'published' && !game?.kind} aria-describedby="game-file-hint" className={fileClass} onChange={(e) => suggestTitle(e.target.files?.[0])} />
              <span id="game-file-hint" className={hintClass}>
                选择或拖入文件。HTML 最大 {GAME_UPLOAD_LIMITS_MIB.html} MiB，ZIP 最大 {GAME_UPLOAD_LIMITS_MIB.zip} MiB。
              </span>
            </label>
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
