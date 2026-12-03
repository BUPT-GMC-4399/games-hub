import { useEffect, useRef, useState } from 'react';
import { Gamepad2, X } from 'lucide-react';
import { api, type PublicAuthConfig, type UserPublic } from '../api';

interface AuthModalProps {
  initialMode: 'login' | 'register';
  authConfig: PublicAuthConfig;
  onClose: () => void;
  onSuccess: (user: UserPublic) => void;
}

export function GitHubIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" className={className}>
      <path d="M12 2C6.477 2 2 6.484 2 12.017c0 4.425 2.865 8.18 6.839 9.504.5.092.682-.217.682-.483 0-.237-.008-.868-.013-1.703-2.782.605-3.369-1.343-3.369-1.343-.454-1.158-1.11-1.466-1.11-1.466-.908-.62.069-.608.069-.608 1.003.07 1.53 1.032 1.53 1.032.892 1.53 2.341 1.088 2.91.832.092-.647.35-1.088.636-1.338-2.22-.253-4.555-1.113-4.555-4.951 0-1.093.39-1.988 1.029-2.688-.103-.253-.446-1.272.098-2.65 0 0 .84-.27 2.75 1.026A9.564 9.564 0 0 1 12 6.844a9.59 9.59 0 0 1 2.504.337c1.909-1.296 2.747-1.027 2.747-1.027.546 1.379.202 2.398.1 2.651.64.7 1.028 1.595 1.028 2.688 0 3.848-2.339 4.695-4.566 4.943.359.309.678.92.678 1.855 0 1.338-.012 2.419-.012 2.747 0 .268.18.58.688.482A10.02 10.02 0 0 0 22 12.017C22 6.484 17.522 2 12 2Z" />
    </svg>
  );
}

export function AuthModal({ initialMode, authConfig, onClose, onSuccess }: AuthModalProps) {
  const [mode, setMode] = useState<'login' | 'register'>(initialMode);
  const [username, setUsername] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    dialog?.showModal();
    inputRef.current?.focus();
    return () => dialog?.close();
  }, []);

  function dismiss() {
    dialogRef.current?.close();
    onClose();
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const resp =
        mode === 'register'
          ? await api.register({
              username,
              display_name: displayName.trim() || undefined,
              password,
            })
          : await api.login({ username, password });
      onSuccess(resp.user);
      dismiss();
    } catch (err) {
      setError(err instanceof Error ? err.message : '操作失败');
    } finally {
      setBusy(false);
    }
  }

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="auth-modal-title"
      className="m-auto max-h-[calc(100dvh_-_2rem)] w-[calc(100%_-_2rem)] max-w-md overflow-y-auto rounded-2xl border border-violet-400/25 bg-[#151428] text-slate-100 shadow-2xl shadow-black/60 backdrop:bg-black/75 backdrop:backdrop-blur-sm"
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) dismiss();
      }}
      onMouseDown={(e) => {
        if (!busy && e.target === e.currentTarget) dismiss();
      }}
    >
      <div className="relative p-4 sm:p-6">
        <button
          type="button"
          onClick={dismiss}
          disabled={busy}
          aria-label="关闭窗口"
          className="absolute right-4 top-4 inline-flex h-9 w-9 cursor-pointer items-center justify-center rounded-xl text-slate-400 transition hover:bg-white/5 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-400"
        >
          <X className="h-5 w-5" aria-hidden="true" />
        </button>

        <div className="mb-5 flex items-center gap-3 pr-10">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-violet-600 to-rose-500 text-white">
            <Gamepad2 className="h-5 w-5" aria-hidden="true" />
          </span>
          <div>
            <h2 id="auth-modal-title" className="font-heading text-lg font-bold text-slate-50">
              {mode === 'login' ? '欢迎回到 Games Hub' : '加入网页游戏创作者社区'}
            </h2>
            <p className="text-xs text-slate-400">上传单 HTML / ZIP 游戏，点赞评论并关注作者</p>
          </div>
        </div>

        {authConfig.github_enabled && (
          <div className="mb-5">
            <a
              href="/api/auth/github/start"
              className="inline-flex h-11 w-full items-center justify-center gap-2.5 rounded-xl border border-slate-400/25 bg-[#201E3A] px-4 text-sm font-semibold text-white transition hover:border-violet-400/60 hover:bg-[#2A274A] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-400"
            >
              <GitHubIcon className="h-5 w-5" />
              {authConfig.github_allow_registration
                ? '使用 GitHub 快速登录 / 注册'
                : '使用已绑定的 GitHub 登录'}
            </a>
            {authConfig.github_allowed_org && (
              <p className="mt-1.5 text-center text-[11px] text-violet-300/80">
                限 GitHub 组织 @{authConfig.github_allowed_org} 成员使用
              </p>
            )}
            <div className="mt-4 flex items-center gap-3 text-[11px] text-slate-500">
              <span className="h-px flex-1 bg-violet-300/15" />
              <span>或使用站内账号密码</span>
              <span className="h-px flex-1 bg-violet-300/15" />
            </div>
          </div>
        )}

        <div className="mb-5 grid grid-cols-2 rounded-xl border border-violet-300/15 bg-[#0F0F21] p-1">
          {(['login', 'register'] as const).map((m) => (
            <button
              key={m}
              type="button"
              aria-pressed={mode === m}
              disabled={busy}
              onClick={() => {
                setMode(m);
                setError(null);
              }}
              className={`min-h-11 cursor-pointer rounded-lg text-sm font-semibold transition ${
                mode === m
                  ? 'bg-violet-600 text-white shadow'
                  : 'text-slate-400 hover:text-slate-100'
              }`}
            >
              {m === 'login' ? '账号登录' : '注册账号'}
            </button>
          ))}
        </div>

        <form onSubmit={submit} className="space-y-4">
          <div>
            <label htmlFor="auth-username" className="mb-1.5 block text-xs font-medium text-slate-300">
              用户名
            </label>
            <input
              ref={inputRef}
              id="auth-username"
              type="text"
              required
              autoComplete="username"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="例如 luty_dev（3-24位字母数字下划线）"
              className="h-11 w-full rounded-xl border border-violet-300/15 bg-[#0D0D1D] px-3.5 text-sm text-slate-100 placeholder:text-slate-500 focus:border-violet-400 focus:outline-none focus:ring-2 focus:ring-violet-500/30"
            />
          </div>

          {mode === 'register' && (
            <div>
              <label htmlFor="auth-display" className="mb-1.5 block text-xs font-medium text-slate-300">
                展示昵称（可选）
              </label>
              <input
                id="auth-display"
                type="text"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                placeholder="默认使用用户名"
                className="h-11 w-full rounded-xl border border-violet-300/15 bg-[#0D0D1D] px-3.5 text-sm text-slate-100 placeholder:text-slate-500 focus:border-violet-400 focus:outline-none focus:ring-2 focus:ring-violet-500/30"
              />
            </div>
          )}

          <div>
            <label htmlFor="auth-password" className="mb-1.5 block text-xs font-medium text-slate-300">
              密码
            </label>
            <input
              id="auth-password"
              type="password"
              required
              minLength={6}
              autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="至少 6 位字符"
              className="h-11 w-full rounded-xl border border-violet-300/15 bg-[#0D0D1D] px-3.5 text-sm text-slate-100 placeholder:text-slate-500 focus:border-violet-400 focus:outline-none focus:ring-2 focus:ring-violet-500/30"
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

          <button
            type="submit"
            disabled={busy}
            className="h-11 w-full cursor-pointer rounded-xl bg-gradient-to-r from-violet-600 to-rose-500 text-sm font-semibold text-white shadow-lg shadow-violet-700/25 transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {busy ? '提交中...' : mode === 'login' ? '立即登录' : '创建账号并登录'}
          </button>
        </form>
      </div>
    </dialog>
  );
}
