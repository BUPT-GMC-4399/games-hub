import { useEffect, useState } from 'react';
import {
  ArrowLeft,
  Check,
  Copy,
  ExternalLink,
  KeyRound,
  Save,
  Shield,
  ShieldCheck,
  Users,
} from 'lucide-react';
import { api, avatarUrl, type AdminSettings, type UserPublic } from '../api';
import { Avatar } from '../components/Navbar';
import { OrgVerifiedBadge } from '../components/OrgVerifiedBadge';

interface AdminPageProps {
  user: UserPublic | null;
  onNavigate: (path: string) => void;
  onSettingsSaved: () => void;
  onUserUpdated: (user: UserPublic) => void;
}

function Toggle({
  id,
  checked,
  onChange,
  label,
  hint,
}: {
  id: string;
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
  hint: string;
}) {
  return (
    <div className="flex items-center justify-between gap-4 rounded-xl border border-violet-300/14 bg-[#0E0E1F] px-4 py-3">
      <div>
        <label htmlFor={id} className="block cursor-pointer text-sm font-medium text-slate-100">
          {label}
        </label>
        <p className="mt-0.5 text-xs text-slate-400">{hint}</p>
      </div>
      <button
        id={id}
        type="button"
        role="switch"
        aria-checked={checked}
        onClick={() => onChange(!checked)}
        className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-400 ${
          checked ? 'bg-violet-600' : 'bg-slate-700'
        }`}
      >
        <span
          className={`inline-block h-4 w-4 rounded-full bg-white shadow transition-transform ${
            checked ? 'translate-x-6' : 'translate-x-1'
          }`}
        />
      </button>
    </div>
  );
}

export function AdminPage({ user, onNavigate, onSettingsSaved, onUserUpdated }: AdminPageProps) {
  const [tab, setTab] = useState<'users' | 'github'>('users');
  const [query, setQuery] = useState('');
  const [roleBusy, setRoleBusy] = useState(false);
  const [roleError, setRoleError] = useState('');
  const [settings, setSettings] = useState<AdminSettings | null>(null);
  const [users, setUsers] = useState<UserPublic[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [copiedCb, setCopiedCb] = useState(false);

  const [enabled, setEnabled] = useState(false);
  const [allowReg, setAllowReg] = useState(true);
  const [clientId, setClientId] = useState('');
  const [clientSecret, setClientSecret] = useState('');
  const [clearSecret, setClearSecret] = useState(false);
  const [callbackUrl, setCallbackUrl] = useState('');
  const [allowedOrg, setAllowedOrg] = useState('');
  const [privateSpaceOrg, setPrivateSpaceOrg] = useState('');

  useEffect(() => {
    if (!user?.is_admin) {
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    Promise.all([api.getAdminSettings(), api.listAdminUsers()])
      .then(([s, list]) => {
        if (cancelled) return;
        setSettings(s);
        setUsers(list);
        setEnabled(s.github_oauth_enabled);
        setAllowReg(s.github_allow_registration);
        setClientId(s.github_client_id);
        setCallbackUrl(s.github_callback_url);
        setAllowedOrg(s.github_allowed_org);
        setPrivateSpaceOrg(s.github_private_space_org);
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : '加载管理配置失败');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [user]);

  if (!user?.is_admin) {
    return (
      <main className="mx-auto max-w-3xl px-4 py-16 text-center">
        <Shield className="mx-auto h-10 w-10 text-rose-400" aria-hidden="true" />
        <h1 className="mt-3 font-heading text-xl font-bold text-white">需要管理员权限</h1>
        <p className="mt-1.5 text-sm text-slate-400">
          当前账号无权访问站点配置页面，请使用管理员账号登录。
        </p>
        <button
          type="button"
          onClick={() => onNavigate('/')}
          className="mt-5 inline-flex h-10 cursor-pointer items-center gap-2 rounded-xl bg-violet-600 px-4 text-sm font-semibold text-white"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          返回游戏广场
        </button>
      </main>
    );
  }

  async function saveSettings(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const updated = await api.updateAdminSettings({
        github_oauth_enabled: enabled,
        github_allow_registration: allowReg,
        github_client_id: clientId.trim(),
        github_client_secret: clientSecret.trim() || undefined,
        clear_github_client_secret: clearSecret || undefined,
        github_callback_url: callbackUrl.trim(),
        github_allowed_org: allowedOrg.trim(),
        github_private_space_org: privateSpaceOrg.trim(),
      });
      setSettings(updated);
      setClientSecret('');
      setClearSecret(false);
      setNotice('配置已保存并立即生效');
      onSettingsSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存失败');
    } finally {
      setSaving(false);
    }
  }

  async function toggleAdmin(target: UserPublic) {
    const nextRole = target.is_admin ? '普通用户' : '管理员';
    if (!window.confirm(`确定将 @${target.username} 设为${nextRole}？`)) return;
    setRoleError('');
    setRoleBusy(true);
    try {
      const updated = await api.updateUserRole(target.id, !target.is_admin);
      setUsers((prev) => prev.map((u) => (u.id === updated.id ? updated : u)));
      if (updated.id === user?.id) onUserUpdated(updated);
    } catch (err) {
      setRoleError(err instanceof Error ? err.message : '修改权限失败');
    } finally {
      setRoleBusy(false);
    }
  }

  const keyword = query.trim().toLowerCase();
  const visibleUsers = users.filter((account) =>
    [account.username, account.display_name, account.github_login].some((value) => value?.toLowerCase().includes(keyword)),
  );
  const adminCount = users.filter((account) => account.is_admin).length;

  const effectiveCallback = callbackUrl.trim() || settings?.suggested_callback_url || '';

  function copyCallback() {
    if (!effectiveCallback) return;
    navigator.clipboard
      ?.writeText(effectiveCallback)
      .then(() => {
        setCopiedCb(true);
        setTimeout(() => setCopiedCb(false), 1600);
      })
      .catch(() => {});
  }

  return (
    <main className="mx-auto max-w-4xl px-4 pb-16 pt-6 sm:px-6">
      <button
        type="button"
        onClick={() => onNavigate('/')}
        className="mb-4 inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-xl border border-violet-300/15 bg-[#141326] px-3 text-xs font-medium text-slate-300 transition hover:border-violet-400/40 hover:text-white"
      >
        <ArrowLeft className="h-4 w-4" aria-hidden="true" />
        返回广场
      </button>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2.5 font-heading text-2xl font-bold text-white">
            <ShieldCheck className="h-6 w-6 text-amber-300" aria-hidden="true" />
            管理员站点配置
          </h1>
        </div>
        {settings && (
          <span
            className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-semibold ${
              settings.github_oauth_enabled
                ? 'border border-emerald-400/35 bg-emerald-500/15 text-emerald-200'
                : 'border border-slate-500/30 bg-slate-500/15 text-slate-300'
            }`}
          >
            GitHub 快速登录：{settings.github_oauth_enabled ? '已启用' : '未启用'}
          </span>
        )}
      </div>

      <nav aria-label="管理员配置" className="mt-5 flex flex-wrap gap-2">
        {([{ id: 'users', label: '用户与权限' }, { id: 'github', label: 'GitHub 登录' }] as const).map(({ id, label }) => (
          <button
            key={id}
            type="button"
            aria-pressed={tab === id}
            onClick={() => setTab(id)}
            className={`min-h-11 cursor-pointer rounded-xl border px-4 text-sm font-semibold focus-visible:outline-2 focus-visible:outline-violet-400 ${tab === id ? 'border-violet-400/45 bg-violet-500/25 text-white' : 'border-violet-300/15 bg-[#141326] text-slate-300 hover:bg-[#211E3D]'}`}
          >
            {label}
          </button>
        ))}
      </nav>
      {loading ? (
        <div role="status" className="mt-6 h-80 animate-pulse rounded-2xl bg-[#151428]">
          <span className="sr-only">正在加载站点配置…</span>
        </div>
      ) : (
        <div className="mt-6 space-y-6">
          {error && !settings && <p role="alert" className="text-sm text-rose-300">{error}</p>}
          {tab === 'github' && settings && <form
            onSubmit={saveSettings}
            className="space-y-5 rounded-2xl border border-violet-300/16 bg-[#151428] p-4 sm:p-6"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="flex items-center gap-2 font-heading text-base font-semibold text-white">
                <KeyRound className="h-4 w-4 text-violet-300" aria-hidden="true" />
                GitHub OAuth 快速登录与绑定配置
              </h2>
              <a
                href="https://github.com/settings/developers"
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 text-xs font-medium text-violet-300 hover:text-violet-200"
              >
                前往 GitHub Developer Settings
                <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
              </a>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <Toggle
                id="toggle-gh-enabled"
                checked={enabled}
                onChange={setEnabled}
                label="开启 GitHub 快速登录"
                hint="开启后登录弹窗将显示「使用 GitHub 快速登录」入口"
              />
              <Toggle
                id="toggle-gh-reg"
                checked={allowReg}
                onChange={setAllowReg}
                label="允许 GitHub 自动注册"
                hint="关闭时仅已绑定 GitHub 的老用户可快捷登录"
              />
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label htmlFor="gh-client-id" className="mb-1.5 block text-xs font-medium text-slate-300">
                  GitHub Client ID
                </label>
                <input
                  id="gh-client-id"
                  type="text"
                  value={clientId}
                  onChange={(e) => setClientId(e.target.value)}
                  placeholder="Ov23li..."
                  className="h-10 w-full rounded-xl border border-violet-300/15 bg-[#0D0D1D] px-3.5 text-sm text-slate-100 placeholder:text-slate-500 font-mono-num focus:border-violet-400 focus:outline-none focus:ring-2 focus:ring-violet-500/30"
                />
              </div>

              <div>
                <label htmlFor="gh-client-secret" className="mb-1.5 block text-xs font-medium text-slate-300">
                  GitHub Client Secret
                </label>
                <input
                  id="gh-client-secret"
                  type="password"
                  value={clientSecret}
                  onChange={(e) => {
                    setClientSecret(e.target.value);
                    if (e.target.value) setClearSecret(false);
                  }}
                  placeholder={
                    settings?.has_github_client_secret
                      ? `已保存 (${settings.github_client_secret_hint})，留空保持不变`
                      : '粘贴 GitHub OAuth App 的 Client Secret'
                  }
                  className="h-10 w-full rounded-xl border border-violet-300/15 bg-[#0D0D1D] px-3.5 text-sm text-slate-100 placeholder:text-slate-500 focus:border-violet-400 focus:outline-none focus:ring-2 focus:ring-violet-500/30"
                />
                {settings?.has_github_client_secret && (
                  <label className="mt-1.5 inline-flex cursor-pointer items-center gap-1.5 text-[11px] text-slate-400">
                    <input
                      type="checkbox"
                      checked={clearSecret}
                      onChange={(e) => setClearSecret(e.target.checked)}
                      className="accent-rose-500"
                    />
                    清空已保存的 Client Secret
                  </label>
                )}
              </div>
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="min-w-0">
                <label htmlFor="gh-callback" className="mb-1.5 block text-xs font-medium text-slate-300">
                  Authorization Callback URL（留空自动推导）
                </label>
                <div className="flex gap-2">
                  <input
                    id="gh-callback"
                    type="url"
                    value={callbackUrl}
                    onChange={(e) => setCallbackUrl(e.target.value)}
                    placeholder={settings?.suggested_callback_url}
                    className="h-11 min-w-0 flex-1 rounded-xl border border-violet-300/15 bg-[#0D0D1D] px-3.5 text-base text-slate-100 placeholder:text-slate-500 font-mono-num focus:border-violet-400 focus:outline-none focus:ring-2 focus:ring-violet-500/30 sm:text-xs"
                  />
                  <button
                    type="button"
                    onClick={copyCallback}
                    title="复制回调地址到 GitHub OAuth App"
                    className="inline-flex h-10 shrink-0 cursor-pointer items-center gap-1 rounded-xl border border-violet-300/18 bg-[#1D1B36] px-3 text-xs text-slate-200 hover:border-violet-400/50"
                  >
                    {copiedCb ? (
                      <Check className="h-3.5 w-3.5 text-emerald-400" aria-hidden="true" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                    )}
                    {copiedCb ? '已复制' : '复制'}
                  </button>
                </div>
                <p className="mt-1 text-[11px] text-slate-500">
                  在 GitHub OAuth App 中填写的回调地址必须与此完全一致
                </p>
              </div>

              <div>
                <label htmlFor="gh-org" className="mb-1.5 block text-xs font-medium text-slate-300">
                  限制 GitHub 登录组织（可选）
                </label>
                <input
                  id="gh-org"
                  type="text"
                  value={allowedOrg}
                  onChange={(e) => setAllowedOrg(e.target.value)}
                  placeholder="留空则允许所有 GitHub 用户登录表空间"
                  className="h-10 w-full rounded-xl border border-violet-300/15 bg-[#0D0D1D] px-3.5 text-sm text-slate-100 placeholder:text-slate-500 focus:border-violet-400 focus:outline-none focus:ring-2 focus:ring-violet-500/30"
                />
                <p className="mt-1 text-[11px] text-slate-500">
                  填写后会拒绝非该组织成员通过 GitHub 登录或绑定
                </p>
              </div>

              <div>
                <label htmlFor="gh-private-org" className="mb-1.5 block text-xs font-medium text-slate-300">
                  里空间允许 GitHub 组织
                </label>
                <input
                  id="gh-private-org"
                  type="text"
                  value={privateSpaceOrg}
                  onChange={(e) => setPrivateSpaceOrg(e.target.value)}
                  placeholder="例如 BUPT-GMC-4399（留空则关闭里空间访问）"
                  className="h-10 w-full rounded-xl border border-violet-300/15 bg-[#0D0D1D] px-3.5 text-sm text-slate-100 placeholder:text-slate-500 focus:border-violet-400 focus:outline-none focus:ring-2 focus:ring-violet-500/30"
                />
                <p className="mt-1 text-[11px] text-slate-500">
                  属于该组织的成员将自动解锁里空间（<code className="text-violet-300">restricted</code> / <code className="text-violet-300">nsfw</code>），不影响普通用户访问表空间
                </p>
              </div>
            </div>

            {error && (
              <p
                role="alert"
                className="rounded-xl border border-rose-500/35 bg-rose-500/12 px-3.5 py-2.5 text-xs text-rose-200"
              >
                {error}
              </p>
            )}
            {notice && (
              <p className="rounded-xl border border-emerald-500/35 bg-emerald-500/12 px-3.5 py-2.5 text-xs text-emerald-200">
                {notice}
              </p>
            )}

            <div className="flex justify-end">
              <button
                type="submit"
                disabled={saving}
                className="inline-flex h-10 cursor-pointer items-center gap-2 rounded-xl bg-gradient-to-r from-violet-600 to-rose-500 px-5 text-sm font-semibold text-white shadow-lg shadow-violet-700/25 transition hover:brightness-110 disabled:opacity-60"
              >
                <Save className="h-4 w-4" aria-hidden="true" />
                {saving ? '保存中...' : '保存配置'}
              </button>
            </div>
          </form>}

          {tab === 'users' && settings && <section className="rounded-2xl border border-violet-300/16 bg-[#151428] p-4 sm:p-6">
            <h2 className="flex items-center gap-2 font-heading text-base font-semibold text-white">
              <Users className="h-4 w-4 text-violet-300" aria-hidden="true" />
              成员与管理员权限
              <span className="text-xs font-normal text-slate-400 font-mono-num">
                ({users.length})
              </span>
            </h2>

            <p className="mt-2 text-sm text-slate-300">普通用户可以试玩和发布作品。管理员还可以配置 GitHub 登录和管理用户角色。</p>
            <input
              type="search"
              aria-label="搜索用户"
              placeholder="搜索用户名、昵称或 GitHub"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              className="mt-4 h-11 w-full rounded-xl border border-violet-300/20 bg-[#0D0D1D] px-3 text-sm text-white placeholder:text-slate-400 focus-visible:outline-2 focus-visible:outline-violet-400"
            />
            {roleError && <p role="alert" className="mt-3 text-sm text-rose-300">{roleError}</p>}
            {visibleUsers.length === 0 && <p role="status" className="mt-4 text-sm text-slate-300">没有匹配的用户。</p>}
            <ul className="mt-3 divide-y divide-violet-300/10">
              {visibleUsers.map((u) => (
                <li key={u.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                  <div className="flex w-full min-w-0 items-start gap-3 sm:w-auto sm:flex-1">
                    <Avatar name={u.display_name} hue={u.avatar_hue} src={avatarUrl(u.id, u.avatar_version)} size="sm" />
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => onNavigate(`/u/${u.username}`)}
                          className="min-w-0 cursor-pointer text-left text-sm font-semibold text-slate-100 hover:text-violet-300"
                        >
                          {u.display_name}
                        </button>
                        {u.can_access_private_space && <OrgVerifiedBadge size="sm" />}
                        <span className={`rounded px-1.5 py-0.5 text-xs font-semibold ${u.is_admin ? 'bg-amber-500/20 text-amber-200' : 'bg-slate-700/60 text-slate-200'}`}>
                          {u.is_admin ? '管理员' : '普通用户'}
                        </span>
                      </div>
                      <p className="mt-1 text-xs text-slate-400">@{u.username} · 注册于 {new Date(u.created_at).toLocaleDateString('zh-CN')}</p>
                      <p className="mt-1 break-words text-xs text-slate-300">{u.github_login ? `GitHub · @${u.github_login}` : 'GitHub 未绑定'}</p>
                      {u.bio && <p className="mt-1 whitespace-pre-wrap break-words text-xs text-slate-400">{u.bio}</p>}
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => toggleAdmin(u)}
                    disabled={roleBusy || (u.is_admin && adminCount === 1)}
                    aria-label={`${u.is_admin ? '取消管理员' : '设为管理员'} @${u.username}`}
                    className={`min-h-11 shrink-0 cursor-pointer rounded-lg border px-3 text-xs font-medium transition disabled:cursor-not-allowed disabled:opacity-60 ${
                      u.is_admin
                        ? 'border-rose-400/35 bg-rose-500/10 text-rose-200 hover:bg-rose-500/20'
                        : 'border-violet-300/20 bg-[#1D1B36] text-slate-200 hover:border-violet-400/50'
                    }`}
                  >
                    {u.is_admin ? '取消管理员' : '设为管理员'}
                  </button>
                </li>
              ))}
            </ul>
          </section>}
        </div>
      )}
    </main>
  );
}
