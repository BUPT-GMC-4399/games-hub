import { useRef } from 'react';
import { Download, MonitorDown, Smartphone } from 'lucide-react';
import { formatBytes, type GameCardItem, type ShowcaseFile } from '../api';

export function PlatformDownload({ game, href, signedIn, onLogin, android }: {
  game: GameCardItem; href: string; signedIn: boolean; onLogin: () => void; android?: ShowcaseFile;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const size = android?.size ?? game.windows_size_bytes;
  const hash = android?.sha256 ?? game.windows_entry_file?.slice(0, 64);
  if (!size || !hash) return null;
  const platform = android ? 'Android' : 'Windows';
  const extension = android ? 'APK' : 'EXE';
  const Icon = android ? Smartphone : MonitorDown;
  const title = platform + '-download-title';
  return (
    <>
      <button type="button" aria-haspopup="dialog" onClick={() => dialog.current?.showModal()}
        className="hub-btn px-3">
        <Icon className="size-4" aria-hidden /> 下载 {platform} 版
        <span className="text-xs font-normal text-slate-300">{formatBytes(size)}</span>
      </button>
      <dialog ref={dialog} aria-labelledby={title}
        className="hub-panel m-auto max-h-[92dvh] w-[min(28rem,92vw)] overflow-y-auto p-5 text-slate-200 shadow-2xl sm:p-6">
        <h2 id={title} className="text-xl font-semibold text-white">下载 {platform} 版</h2>
        <p className="mt-3 wrap-anywhere font-semibold">{game.title}</p>
        <p className="mt-1 text-sm text-slate-300">@{game.author_username} · {extension} · {formatBytes(size)}</p>
        <p className="my-4 rounded-xl bg-amber-400/10 p-3 text-sm leading-6 text-amber-200">{android ? 'APK 将在 Android 设备上安装。请核对来源和应用权限，只安装你信任的程序。' : 'EXE 在本机运行，不受网页沙盒保护。请核对文件来源，只运行你信任的程序。'}</p>
        <p className="text-xs text-slate-400">SHA-256 文件校验值</p>
        <code className="mt-1 block select-all break-all rounded-lg bg-black/30 p-3 text-xs leading-5">{hash}</code>
        <div className="mt-6 flex flex-wrap justify-end gap-3">
          <button type="button" onClick={() => dialog.current?.close()} className="hub-btn">取消</button>
          {signedIn ? <a download href={href} onClick={() => dialog.current?.close()}
            className="hub-btn hub-primary">
            <Download className="size-4" aria-hidden /> 下载 {extension}
          </a> : <button type="button" onClick={() => { dialog.current?.close(); onLogin(); }}
            className="hub-btn hub-primary">登录后下载</button>}
        </div>
      </dialog>
    </>
  );
}
