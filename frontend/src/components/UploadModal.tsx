import { useEffect, useState } from 'react';
import { FileCode2, FolderArchive, ImagePlus, UploadCloud, X } from 'lucide-react';
import { api, CATEGORIES, formatBytes, type GameDetail } from '../api';

interface UploadModalProps {
  editing?: GameDetail | null;
  onClose: () => void;
  onSaved: (game: GameDetail) => void;
}

export function UploadModal({ editing, onClose, onSaved }: UploadModalProps) {
  const [title, setTitle] = useState(editing?.title ?? '');
  const [summary, setSummary] = useState(editing?.summary ?? '');
  const [description, setDescription] = useState(editing?.description ?? '');
  const [category, setCategory] = useState(editing?.category ?? 'arcade');
  const [tags, setTags] = useState(editing?.tags.join(', ') ?? '');
  const [gameFile, setGameFile] = useState<File | null>(null);
  const [coverFile, setCoverFile] = useState<File | null>(null);
  const [coverPreview, setCoverPreview] = useState<string | null>(editing?.cover_url ?? null);
  const [dragActive, setDragActive] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  useEffect(() => {
    if (!coverFile) return;
    const url = URL.createObjectURL(coverFile);
    setCoverPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [coverFile]);

  function handleSelectGame(file: File | null) {
    if (!file) return;
    setGameFile(file);
    if (!title.trim()) {
      const base = file.name.replace(/\.(html?|zip)$/i, '').replace(/[_-]+/g, ' ');
      setTitle(base);
    }
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (!editing && !gameFile) {
      setError('请先选择 .html 单文件游戏或 .zip 多文件工程包');
      return;
    }

    const fd = new FormData();
    fd.append('title', title.trim());
    fd.append('summary', summary.trim());
    fd.append('description', description.trim());
    fd.append('category', category);
    fd.append('tags', tags);
    if (gameFile) fd.append('game_file', gameFile);
    if (coverFile) fd.append('cover_file', coverFile);

    setBusy(true);
    try {
      const saved = editing
        ? await api.updateGame(editing.slug, fd)
        : await api.uploadGame(fd);
      onSaved(saved);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : '上传失败');
    } finally {
      setBusy(false);
    }
  }

  const detectedKind = gameFile
    ? gameFile.name.toLowerCase().endsWith('.zip')
      ? 'ZIP 多文件工程包'
      : '单 HTML 文件'
    : null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="upload-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-black/78 p-4 backdrop-blur-sm"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="relative my-6 w-full max-w-2xl rounded-2xl border border-violet-400/25 bg-[#151428] p-6 shadow-2xl shadow-black/60">
        <button
          type="button"
          onClick={onClose}
          aria-label="关闭窗口"
          className="absolute right-4 top-4 inline-flex h-9 w-9 cursor-pointer items-center justify-center rounded-xl text-slate-400 transition hover:bg-white/5 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-400"
        >
          <X className="h-5 w-5" aria-hidden="true" />
        </button>

        <h2 id="upload-modal-title" className="font-heading text-xl font-bold text-slate-50">
          {editing ? '更新游戏作品' : '发布你的网页游戏'}
        </h2>
        <p className="mt-1 text-xs text-slate-400">
          支持单文件 <code className="text-emerald-300">.html</code>（≤20MB）或包含{' '}
          <code className="text-amber-300">index.html</code> 的{' '}
          <code className="text-amber-300">.zip</code> 构建包（Three.js / Canvas / Godot / Unity WebGL 等，≤60MB）
        </p>

        <form onSubmit={submit} className="mt-5 space-y-4">
          <div className="grid gap-4 sm:grid-cols-3">
            <label
              onDragOver={(e) => {
                e.preventDefault();
                setDragActive(true);
              }}
              onDragLeave={() => setDragActive(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragActive(false);
                handleSelectGame(e.dataTransfer.files[0] ?? null);
              }}
              className={`sm:col-span-2 flex min-h-[124px] cursor-pointer flex-col items-center justify-center rounded-xl border-2 border-dashed p-4 text-center transition ${
                dragActive
                  ? 'border-violet-400 bg-violet-500/15'
                  : 'border-violet-300/25 bg-[#0E0E1F] hover:border-violet-400/60'
              }`}
            >
              <input
                type="file"
                accept=".html,.htm,.zip"
                className="sr-only"
                onChange={(e) => handleSelectGame(e.target.files?.[0] ?? null)}
              />
              {gameFile ? (
                <>
                  {gameFile.name.toLowerCase().endsWith('.zip') ? (
                    <FolderArchive className="h-7 w-7 text-amber-300" aria-hidden="true" />
                  ) : (
                    <FileCode2 className="h-7 w-7 text-emerald-300" aria-hidden="true" />
                  )}
                  <span className="mt-2 max-w-full truncate text-sm font-semibold text-slate-100">
                    {gameFile.name}
                  </span>
                  <span className="mt-0.5 text-xs text-slate-400">
                    {detectedKind} · {formatBytes(gameFile.size)}（点击重新选择）
                  </span>
                </>
              ) : (
                <>
                  <UploadCloud className="h-7 w-7 text-violet-300" aria-hidden="true" />
                  <span className="mt-2 text-sm font-medium text-slate-200">
                    {editing ? '拖拽新版本文件以替换（可选）' : '拖拽或点击选择 .html / .zip 游戏包'}
                  </span>
                  <span className="mt-0.5 text-xs text-slate-500">
                    ZIP 若含单层顶层目录会自动解包对齐 index.html
                  </span>
                </>
              )}
            </label>

            <label className="relative flex min-h-[124px] cursor-pointer flex-col items-center justify-center overflow-hidden rounded-xl border border-violet-300/20 bg-[#0E0E1F] p-2 text-center transition hover:border-violet-400/55">
              <input
                type="file"
                accept="image/png,image/jpeg,image/webp,image/gif"
                className="sr-only"
                onChange={(e) => setCoverFile(e.target.files?.[0] ?? null)}
              />
              {coverPreview ? (
                <img
                  src={coverPreview}
                  alt="封面预览"
                  className="h-full w-full rounded-lg object-cover"
                />
              ) : (
                <>
                  <ImagePlus className="h-6 w-6 text-slate-400" aria-hidden="true" />
                  <span className="mt-1.5 text-xs font-medium text-slate-300">封面图（可选）</span>
                  <span className="mt-0.5 text-[11px] text-slate-500">留空将自动生成街机封面</span>
                </>
              )}
            </label>
          </div>

          <div className="grid gap-4 sm:grid-cols-3">
            <div className="sm:col-span-2">
              <label htmlFor="game-title" className="mb-1 block text-xs font-medium text-slate-300">
                作品标题 *
              </label>
              <input
                id="game-title"
                type="text"
                required
                maxLength={80}
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="给你的游戏起个响亮的名字"
                className="h-10 w-full rounded-xl border border-violet-300/15 bg-[#0D0D1D] px-3.5 text-sm text-slate-100 placeholder:text-slate-500 focus:border-violet-400 focus:outline-none focus:ring-2 focus:ring-violet-500/30"
              />
            </div>

            <div>
              <label htmlFor="game-cat" className="mb-1 block text-xs font-medium text-slate-300">
                分类
              </label>
              <select
                id="game-cat"
                value={category}
                onChange={(e) => setCategory(e.target.value)}
                className="h-10 w-full rounded-xl border border-violet-300/15 bg-[#0D0D1D] px-3 text-sm text-slate-100 focus:border-violet-400 focus:outline-none focus:ring-2 focus:ring-violet-500/30"
              >
                {CATEGORIES.filter((c) => c.id !== 'all').map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div>
            <label htmlFor="game-summary" className="mb-1 block text-xs font-medium text-slate-300">
              一句话简介
            </label>
            <input
              id="game-summary"
              type="text"
              maxLength={200}
              value={summary}
              onChange={(e) => setSummary(e.target.value)}
              placeholder="展示在首页卡片上，例如：WASD 操控飞船在弹幕中生存"
              className="h-10 w-full rounded-xl border border-violet-300/15 bg-[#0D0D1D] px-3.5 text-sm text-slate-100 placeholder:text-slate-500 focus:border-violet-400 focus:outline-none focus:ring-2 focus:ring-violet-500/30"
            />
          </div>

          <div>
            <label htmlFor="game-tags" className="mb-1 block text-xs font-medium text-slate-300">
              标签（逗号分隔，最多 6 个）
            </label>
            <input
              id="game-tags"
              type="text"
              value={tags}
              onChange={(e) => setTags(e.target.value)}
              placeholder="threejs, roguelike, canvas, pixel"
              className="h-10 w-full rounded-xl border border-violet-300/15 bg-[#0D0D1D] px-3.5 text-sm text-slate-100 placeholder:text-slate-500 focus:border-violet-400 focus:outline-none focus:ring-2 focus:ring-violet-500/30"
            />
          </div>

          <div>
            <label htmlFor="game-desc" className="mb-1 block text-xs font-medium text-slate-300">
              操作说明与开发手记
            </label>
            <textarea
              id="game-desc"
              rows={3}
              maxLength={4000}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="介绍按键操作、玩法亮点或更新日志..."
              className="w-full rounded-xl border border-violet-300/15 bg-[#0D0D1D] p-3 text-sm text-slate-100 placeholder:text-slate-500 focus:border-violet-400 focus:outline-none focus:ring-2 focus:ring-violet-500/30"
            />
          </div>

          {error && (
            <p
              role="alert"
              className="rounded-xl border border-rose-500/35 bg-rose-500/12 px-3.5 py-2.5 text-xs text-rose-200"
            >
              {error}
            </p>
          )}

          <div className="flex justify-end gap-2.5 pt-1">
            <button
              type="button"
              onClick={onClose}
              className="h-10 cursor-pointer rounded-xl border border-violet-300/18 px-4 text-sm font-medium text-slate-300 transition hover:bg-white/5"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={busy}
              className="h-10 cursor-pointer rounded-xl bg-gradient-to-r from-violet-600 to-rose-500 px-5 text-sm font-semibold text-white shadow-lg shadow-violet-700/25 transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {busy ? '上传处理中...' : editing ? '保存更新' : '发布上线'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
