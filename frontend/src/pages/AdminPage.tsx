import { useEffect, useState } from 'react';
import {
  ArrowLeft,
  CalendarDays,
  Check,
  Copy,
  ExternalLink,
  KeyRound,
  Save,
  Shield,
  ShieldCheck,
  Users,
} from 'lucide-react';
import { api, avatarUrl, type AdminSettings, type OrgRepository, type UserPublic } from '../api';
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
    <div className="flex items-center justify-between gap-4 rounded-xl border border-violet-300/14 bg-(--color-background) px-4 py-3">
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
        className={`relative inline-flex h-6 w-11 shrink-0 after:absolute after:-inset-y-2.5 after:inset-x-0 cursor-pointer items-center rounded-full transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-400 ${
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
    <main className="mx-auto max-w-5xl px-4 pb-16 pt-6 sm:px-6">
      <button
        type="button"
        onClick={() => onNavigate('/')}
        className="mb-3 inline-flex min-h-11 items-center gap-2 rounded-md text-sm text-slate-300 hover:text-violet-200"
      >
        <ArrowLeft className="h-4 w-4" aria-hidden="true" />
        返回广场
      </button>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="hub-title flex items-center gap-2.5">
            <ShieldCheck className="size-7 text-violet-300" aria-hidden="true" />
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

      <nav aria-label="管理员配置" className="mt-5 flex flex-wrap items-center gap-1 sm:gap-2">
        {([{ id: 'users', label: '用户与权限' }, { id: 'github', label: 'GitHub 登录' }] as const).map(({ id, label }) => (
          <button
            key={id}
            type="button"
            aria-pressed={tab === id}
            onClick={() => setTab(id)}
            className="hub-tab max-sm:px-2"
          >
            {label}
          </button>
        ))}
        <button className="hub-btn ml-auto" type="button" onClick={() => onNavigate('/admin/events')}>
          <CalendarDays size={17} aria-hidden />活动管理
        </button>
      </nav>
      {loading ? (
        <div role="status" className="mt-6 h-80 animate-pulse rounded-2xl bg-(--color-surface)">
          <span className="sr-only">正在加载站点配置…</span>
        </div>
      ) : (
        <div className="mt-4 space-y-6">
          {error && !settings && <p role="alert" className="text-sm text-rose-300">{error}</p>}
          {tab === 'github' && settings && <form
            onSubmit={saveSettings}
            className="space-y-5 hub-panel p-4 sm:p-6"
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
                  className="hub-input font-mono-num"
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
                  className="hub-input"
                />
                {settings?.has_github_client_secret && (
                  <label className="mt-1.5 inline-flex cursor-pointer items-center gap-1.5 text-xs text-slate-400">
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
                    className="hub-input font-mono-num flex-1"
                  />
                  <button
                    type="button"
                    onClick={copyCallback}
                    title="复制回调地址到 GitHub OAuth App"
                    className="hub-btn shrink-0"
                  >
                    {copiedCb ? (
                      <Check className="h-3.5 w-3.5 text-emerald-400" aria-hidden="true" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                    )}
                    {copiedCb ? '已复制' : '复制'}
                  </button>
                </div>
                <p className="mt-1 text-xs text-slate-400">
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
                  className="hub-input"
                />
                <p className="mt-1 text-xs text-slate-400">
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
                  className="hub-input"
                />
                <p className="mt-1 text-xs text-slate-400">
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
              <p role="status" className="rounded-xl border border-emerald-500/35 bg-emerald-500/12 px-3.5 py-2.5 text-xs text-emerald-200">
                {notice}
              </p>
            )}

            <div className="flex justify-end">
              <button
                type="submit"
                disabled={saving}
                className="hub-btn hub-primary"
              >
                <Save className="h-4 w-4" aria-hidden="true" />
                {saving ? '保存中...' : '保存配置'}
              </button>
            </div>
          </form>}

          {tab === 'users' && settings && <section className="hub-panel p-4 sm:p-6">
            <h2 className="flex items-center gap-2 font-heading text-base font-semibold text-white">
              <Users className="h-4 w-4 text-violet-300" aria-hidden="true" />
              成员与管理员权限
              <span className="text-xs font-normal text-slate-400 font-mono-num">
                ({users.length})
              </span>
            </h2>

            <p className="mt-2 text-sm text-slate-300">普通用户可以试玩和发布作品。管理员还可以组织活动、配置 GitHub 登录和管理用户角色。</p>
            <input
              type="search"
              aria-label="搜索用户"
              placeholder="搜索用户名、昵称或 GitHub"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              className="hub-input mt-4"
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
                      {u.github_login && <OrgAssignment account={u} />}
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
                        : 'border-violet-300/20 bg-(--color-card) text-slate-200 hover:border-violet-400/50'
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

function OrgAssignment({ account }: { account: UserPublic }) {
  const [repo, setRepo] = useState<OrgRepository | null>();
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function run(action: () => Promise<OrgRepository | null>) {
    setBusy(true);
    setError('');
    try { setRepo(await action()); } catch (err) {
      setError(err instanceof Error ? err.message : '操作失败');
    } finally { setBusy(false); }
  }
  return (
    <details className="mt-2 text-xs" onToggle={event => {
      if (event.currentTarget.open) void run(() => api.adminOrgRepo(account.id));
    }}>
      <summary className="cursor-pointer py-1 text-violet-200">管理组织仓库</summary>
      {repo ? (
        <div className="flex flex-wrap items-center gap-2">
          <span className="break-all">{repo.full_name}</span>
          <button type="button" className="hub-btn" disabled={busy} onClick={() => {
            if (window.confirm('解除与 ' + repo.full_name + ' 的关联并将相关作品转为草稿？')) {
              void run(async () => { await api.removeOrgRepo(account.id); return null; });
            }
          }}>解除关联</button>
        </div>
      ) : repo === null && (
        <form className="flex flex-wrap items-center gap-2" onSubmit={event => {
          event.preventDefault();
          if (window.confirm('允许 @' + account.username + ' 从 ' + name + ' 发布作品？请先确认 GitHub 写入权限已分配。')) {
            void run(() => api.assignOrgRepo(account.id, name.trim()));
          }
        }}>
          <input className="hub-input" required value={name} placeholder="组织名/公开仓库名" aria-label="组织仓库名"
            onChange={event => setName(event.target.value)} />
          <button type="submit" className="hub-btn" disabled={busy}>关联已有仓库</button>
        </form>
      )}
      {busy && <p role="status">处理中…</p>}
      {error && <p role="alert" className="text-rose-200">{error}</p>}
    </details>
  );
}
