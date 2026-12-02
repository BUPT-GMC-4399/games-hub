import { useEffect, useRef, useState } from 'react';
import { Gamepad2, X } from 'lucide-react';
import { api, type UserPublic } from '../api';

interface AuthModalProps {
  initialMode: 'login' | 'register';
  onClose: () => void;
  onSuccess: (user: UserPublic) => void;
}

export function AuthModal({ initialMode, onClose, onSuccess }: AuthModalProps) {
  const [mode, setMode] = useState<'login' | 'register'>(initialMode);
  const [username, setUsername] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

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
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : '操作失败');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="auth-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="relative w-full max-w-md rounded-2xl border border-violet-400/25 bg-[#151428] p-6 shadow-2xl shadow-black/60">
        <button
          type="button"
          onClick={onClose}
          aria-label="关闭窗口"
          className="absolute right-4 top-4 inline-flex h-9 w-9 cursor-pointer items-center justify-center rounded-xl text-slate-400 transition hover:bg-white/5 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-400"
        >
          <X className="h-5 w-5" aria-hidden="true" />
        </button>

        <div className="mb-5 flex items-center gap-3">
          <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-gradient-to-br from-violet-600 to-rose-500 text-white">
            <Gamepad2 className="h-5 w-5" aria-hidden="true" />
          </span>
          <div>
            <h2 id="auth-modal-title" className="font-heading text-lg font-bold text-slate-50">
              {mode === 'login' ? '欢迎回到 Games Hub' : '加入网页游戏创作者社区'}
            </h2>
            <p className="text-xs text-slate-400">上传单 HTML / ZIP 游戏，点赞评论并关注作者</p>
          </div>
        </div>

        <div className="mb-5 grid grid-cols-2 rounded-xl border border-violet-300/15 bg-[#0F0F21] p-1">
          {(['login', 'register'] as const).map((m) => (
            <button
              key={m}
              type="button"
              onClick={() => {
                setMode(m);
                setError(null);
              }}
              className={`h-9 cursor-pointer rounded-lg text-sm font-semibold transition ${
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
    </div>
  );
}
