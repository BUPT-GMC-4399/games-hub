import { useEffect, useState, type FormEvent } from 'react';
import { ArrowLeft, ImagePlus, KeyRound } from 'lucide-react';
import { api, avatarUrl, type McpToken, type PasswordStatus, type PublicAuthConfig, type UserPublic } from '../api';
import { GitHubIcon } from '../components/AuthModal';
import { Avatar } from '../components/Navbar';
import { OrgVerifiedBadge } from '../components/OrgVerifiedBadge';

interface SettingsPageProps {
  user: UserPublic;
  authConfig: PublicAuthConfig;
  onNavigate: (path: string) => void;
  onUserUpdated: (user: UserPublic) => void;
  onPasswordChanged: () => void;
}

const panel = 'hub-panel min-w-0 p-4 sm:p-6';
const field = 'hub-input mt-1.5';
const button = 'hub-btn';
const primary = 'hub-btn hub-primary';

type Feedback = { text: string; error?: boolean };

function Result({ feedback }: { feedback: Feedback | null }) {
  return feedback ? (
    <p role={feedback.error ? 'alert' : 'status'} className={feedback.error ? 'text-sm text-rose-300' : 'text-sm text-emerald-300'}>
      {feedback.text}
    </p>
  ) : null;
}

async function makeAvatar(file: File): Promise<Blob> {
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type) || file.size > 5 * 1024 * 1024) {
    throw new Error('请选择不超过 5 MB 的 PNG、JPEG 或 WebP 图片');
  }
  const image = await createImageBitmap(file).catch(() => { throw new Error('图片无法读取，请换一张重试'); });
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 128;
  const context = canvas.getContext('2d');
  const side = Math.min(image.width, image.height);
  try {
    if (!context) throw new Error('当前浏览器无法处理头像图片');
    context.drawImage(image, (image.width - side) / 2, (image.height - side) / 2, side, side, 0, 0, 128, 128);
  } finally {
    image.close();
  }
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error('头像转换失败')), 'image/png');
  });
}

function ProfileSettings({ user, onUserUpdated }: Pick<SettingsPageProps, 'user' | 'onUserUpdated'>) {
  const [displayName, setDisplayName] = useState(user.display_name);
  const [bio, setBio] = useState(user.bio);
  const [hue, setHue] = useState(user.avatar_hue);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<Feedback | null>(null);

  async function save(update: () => Promise<UserPublic>, message: string) {
    setBusy(true);
    setFeedback(null);
    try {
      const updated = await update();
      onUserUpdated(updated);
      setFeedback({ text: message });
    } catch (error) {
      setFeedback({ text: (error as Error).message, error: true });
    } finally {
      setBusy(false);
    }
  }

  function saveProfile(e: FormEvent) {
    e.preventDefault();
    void save(async () => {
      const { user: updated } = await api.updateMe({ display_name: displayName.trim(), bio: bio.trim(), avatar_hue: hue });
      setDisplayName(updated.display_name);
      setBio(updated.bio);
      return updated;
    }, '个人资料已保存');
  }

  return (
    <section className={panel} aria-labelledby="profile-settings">
      <h2 id="profile-settings" className="font-heading text-lg font-semibold text-white">头像与资料</h2>
      <div className="my-5 flex flex-wrap items-center gap-3 border-b border-violet-300/12 pb-5 sm:gap-4">
        <Avatar name={user.display_name} hue={user.avatar_hue} src={avatarUrl(user.id, user.avatar_version)} size="lg" />
        <div className="min-w-0">
          <p className="flex items-center gap-1.5 break-words font-semibold text-white">
            <span>{user.display_name}</span>
            {user.can_access_private_space && <OrgVerifiedBadge size="sm" />}
          </p>
          <p className="text-sm text-slate-400">@{user.username}</p>
        </div>
        <div className="flex w-full flex-wrap gap-2 sm:ml-auto sm:w-auto">
          <label className={`${button} cursor-pointer focus-within:outline-2 focus-within:outline-violet-400 ${busy ? 'pointer-events-none opacity-60' : ''}`}>
            <ImagePlus className="h-4 w-4" aria-hidden="true" />
            上传头像
            <input
              type="file"
              className="sr-only"
              accept="image/png,image/jpeg,image/webp"
              disabled={busy}
              onChange={(e) => {
                const file = e.currentTarget.files?.[0];
                e.currentTarget.value = '';
                if (file) void save(async () => api.uploadAvatar(await makeAvatar(file)), '头像已更新');
              }}
            />
          </label>
          {user.avatar_version && (
            <button type="button" className={button} disabled={busy} onClick={() => void save(api.removeAvatar, '已恢复默认头像')}>
              恢复默认头像
            </button>
          )}
        </div>
      </div>
      <form onSubmit={saveProfile} className="space-y-4">
        <label className="block text-sm font-medium text-slate-200">
          昵称
          <input className={field} value={displayName} onChange={(e) => setDisplayName(e.target.value)} required maxLength={40} autoComplete="nickname" />
        </label>
        <label className="block text-sm font-medium text-slate-200">
          个人简介
          <textarea className={field} rows={3} value={bio} onChange={(e) => setBio(e.target.value)} maxLength={280} />
        </label>
        {!user.avatar_version && (
          <label className="block text-sm font-medium text-slate-200">
            默认头像色相
            <input className="mt-2 block h-7 w-full accent-violet-500" type="range" min={0} max={359} value={hue} onChange={(e) => setHue(Number(e.target.value))} />
          </label>
        )}
        <button type="submit" className={primary} disabled={busy || !displayName.trim()}>保存资料</button>
        <Result feedback={feedback} />
      </form>
    </section>
  );
}

function McpTokenSettings() {
  const [tokens, setTokens] = useState<McpToken[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState('');
  const [created, setCreated] = useState<{ info: McpToken; token: string } | null>(null);
  const [feedback, setFeedback] = useState<Feedback | null>(null);

  useEffect(() => {
    let active = true;
    void api.listMcpTokens().then((list) => {
      if (active) setTokens(list);
    }).catch((error: Error) => {
      if (active) setFeedback({ text: error.message, error: true });
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => { active = false; };
  }, []);

  async function create(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setFeedback(null);
    try {
      const result = await api.createMcpToken(name.trim());
      setTokens((list) => [result.info, ...list]);
      setCreated(result);
      setName('');
      setFeedback({ text: 'MCP 令牌已生成' });
    } catch (error) {
      setFeedback({ text: (error as Error).message, error: true });
    } finally {
      setBusy(false);
    }
  }

  async function revoke(id: string) {
    setBusy(true);
    setFeedback(null);
    try {
      await api.revokeMcpToken(id);
      setTokens((list) => list.filter((token) => token.id !== id));
      setCreated((previous) => previous?.info.id === id ? null : previous);
      setFeedback({ text: 'MCP 令牌已撤销' });
    } catch (error) {
      setFeedback({ text: (error as Error).message, error: true });
    } finally {
      setBusy(false);
    }
  }

  async function copyToken(token: string) {
    try {
      await navigator.clipboard.writeText(token);
      setFeedback({ text: '令牌已复制' });
    } catch {
      setFeedback({ text: '无法访问剪贴板，请手动复制令牌。', error: true });
    }
  }

  return (
    <section className={`${panel} space-y-4`} aria-labelledby="mcp-token-settings">
      <div>
        <h2 id="mcp-token-settings" className="font-heading text-lg font-semibold text-white">MCP 令牌</h2>
        <p className="mt-2 text-sm text-slate-300">授权 MCP 客户端上传和编辑你的作品。令牌有效期为 90 天，可随时撤销。</p>
        <a className="mt-2 inline-flex min-h-11 items-center text-sm text-violet-300 underline underline-offset-4" href="/docs/mcp/">查看 MCP 接入说明</a>
      </div>
      <form onSubmit={create} className="flex flex-wrap items-end gap-3">
        <label className="block w-full text-sm text-slate-200 sm:flex-1">
          令牌名称
          <input className={field} value={name} onChange={(e) => setName(e.target.value)} maxLength={60} required />
        </label>
        <button type="submit" className={primary} disabled={loading || busy || !name.trim() || !!created}>生成令牌</button>
      </form>
      {created && (
        <div className="space-y-2 rounded-xl border border-violet-300/20 p-3">
          <p id="mcp-token-help" className="text-sm text-slate-300">完整令牌仅显示一次，请保存到 MCP 客户端的配置中。</p>
          <input className={field} aria-label="新生成的 MCP 令牌" aria-describedby="mcp-token-help" readOnly value={created.token} onFocus={(e) => e.currentTarget.select()} />
          <div className="flex flex-wrap gap-2">
            <button type="button" className={button} onClick={() => void copyToken(created.token)}>复制令牌</button>
            <button type="button" className={button} onClick={() => setCreated(null)}>关闭令牌显示</button>
          </div>
        </div>
      )}
      {loading && <p role="status" className="text-sm text-slate-300">正在加载 MCP 令牌…</p>}
      {tokens.length > 0 && (
        <ul className="divide-y divide-violet-300/15">
          {tokens.map((token) => {
            const expiry = new Date(token.expires_at);
            return (
              <li key={token.id} className="flex items-center justify-between gap-3 py-2">
                <div className="min-w-0">
                  <p className="wrap-anywhere text-sm font-medium text-white">{token.name}</p>
                  <p className="text-sm text-slate-300">{expiry.getTime() <= Date.now() ? '已过期' : `${expiry.toLocaleDateString('zh-CN')} 到期`}</p>
                </div>
                <button type="button" className={`${button} shrink-0`} disabled={busy} aria-label={`撤销 ${token.name}`} onClick={() => void revoke(token.id)}>撤销</button>
              </li>
            );
          })}
        </ul>
      )}
      <Result feedback={feedback} />
    </section>
  );
}

export function SettingsPage({ user, authConfig, onNavigate, onUserUpdated, onPasswordChanged }: SettingsPageProps) {
  const [security, setSecurity] = useState<PasswordStatus | null>(null);
  const [securityError, setSecurityError] = useState<Feedback | null>(null);
  const [githubFeedback, setGithubFeedback] = useState<Feedback | null>(null);
  const [githubBusy, setGithubBusy] = useState(false);
  const [changing, setChanging] = useState(false);

  useEffect(() => {
    let active = true;
    api.passwordStatus()
      .then((status) => { if (active) setSecurity(status); })
      .catch((error: Error) => { if (active) setSecurityError({ text: error.message, error: true }); });
    return () => { active = false; };
  }, [user.github_login]);

  async function updateGithub(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const password = String(new FormData(form).get('password'));
    setGithubBusy(true);
    setGithubFeedback(null);
    try {
      if (user.github_login) {
        onUserUpdated(await api.unlinkGithub(password));
        form.reset();
        setGithubFeedback({ text: 'GitHub 已解绑' });
      } else {
        const { url } = await api.linkGithub(password);
        window.location.assign(url);
      }
    } catch (error) {
      setGithubFeedback({ text: (error as Error).message, error: true });
    } finally {
      setGithubBusy(false);
    }
  }

  async function changePassword(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const values = new FormData(e.currentTarget);
    const next = String(values.get('new_password'));
    if (next !== values.get('confirm_password')) {
      setSecurityError({ text: '两次输入的新密码不一致', error: true });
      return;
    }
    setChanging(true);
    setSecurityError(null);
    try {
      await api.changePassword({
        current_password: security?.github_verified ? undefined : String(values.get('current_password')),
        new_password: next,
      });
      onPasswordChanged();
    } catch (error) {
      setSecurityError({ text: (error as Error).message, error: true });
    } finally {
      setChanging(false);
    }
  }

  return (
    <main className="mx-auto grid max-w-5xl items-start gap-6 px-4 pt-6 pb-16 sm:px-6 lg:grid-cols-[13rem_1fr]">
      <aside className="lg:sticky lg:top-24">
        <button type="button" className="inline-flex min-h-11 items-center gap-2 text-sm text-slate-300 hover:text-violet-200" onClick={() => onNavigate('/dashboard')}>
          <ArrowLeft className="h-4 w-4" aria-hidden="true" /> 我的看板
        </button>
        <h1 className="hub-title mt-2">个人配置</h1>
        <nav aria-label="配置分区" className="mt-4 grid grid-cols-2 gap-1 text-sm text-slate-300 sm:grid-cols-4 lg:grid-cols-1">
          {[['profile-settings', '个人资料'], ['github-settings', 'GitHub 绑定'], ['password', '账号密码'], ['mcp-token-settings', 'MCP 令牌']].map(([id, label]) => (
            <a key={id} href={`#${id}`} className="inline-flex min-h-11 items-center rounded-lg px-3 hover:bg-white/5 hover:text-white">{label}</a>
          ))}
        </nav>
      </aside>
      <div className="min-w-0 space-y-5">
        <ProfileSettings user={user} onUserUpdated={onUserUpdated} />

        <section className={panel} aria-labelledby="github-settings">
          <h2 id="github-settings" className="flex items-center gap-2 font-heading text-lg font-semibold text-white">
            <GitHubIcon className="h-5 w-5" /> GitHub 绑定
          </h2>
          <p className="mt-2 break-words text-sm text-slate-300">
            {user.github_login
              ? `已绑定 @${user.github_login}`
              : authConfig.github_enabled
                ? authConfig.github_private_space_org
                  ? `绑定属于 ${authConfig.github_private_space_org} 组织的 GitHub 账号后，可一键登录并解锁里空间。`
                  : '绑定后可使用 GitHub 登录当前账号。'
                : '管理员尚未开启 GitHub 登录。'}
          </p>
          {(user.github_login || authConfig.github_enabled) && (
            <p className="mt-2 text-sm leading-6 text-slate-400">
              站点启用同步后，绑定账号的公开作品会自动同步网页包、EXE 和 APK 至组织私有仓库，仅组织成员可查看和维护。
              {user.github_login && '解绑会停止后续同步并收回仓库维护权限，站内作品保持原有发布状态。'}
              解绑或下架不会删除已同步的版本。
            </p>
          )}
          {user.github_login && authConfig.github_private_space_org && (
            <div className="mt-3 flex flex-wrap items-center gap-3 rounded-xl border border-violet-300/15 bg-(--color-background) px-3.5 py-2.5 text-xs">
              <span
                className={`rounded-full px-2.5 py-0.5 font-semibold ${
                  user.can_access_private_space
                    ? 'border border-emerald-400/40 bg-emerald-500/20 text-emerald-200'
                    : 'border border-slate-500/40 bg-slate-700/40 text-slate-300'
                }`}
              >
                {user.can_access_private_space
                  ? `已认证 ${authConfig.github_private_space_org} 组织成员 · 里空间已解锁`
                  : user.github_org_checked_at
                    ? `未检测到 ${authConfig.github_private_space_org} 组织成员身份`
                    : `尚未校验 ${authConfig.github_private_space_org} 组织成员身份`}
              </span>
              {authConfig.github_enabled && (
                <a
                  href="/api/auth/github/start?mode=refresh_org"
                  className="font-medium text-violet-300 underline decoration-violet-400/50 underline-offset-4 hover:text-violet-200"
                >
                  重新验证组织身份
                </a>
              )}
            </div>
          )}
          {user.github_login && security && !security.has_password && (
            <p className="mt-4 text-sm text-slate-300">设置站内密码后即可解绑。</p>
          )}
          {security?.has_password && (user.github_login || authConfig.github_enabled) && (
            <form onSubmit={updateGithub} className="mt-4 flex flex-wrap items-end gap-3">
              <label className="block w-full text-sm text-slate-300 sm:flex-1">
                {user.github_login ? '确认站内密码后解绑' : '确认站内密码后绑定'}
                <input type="password" name="password" className={field} required autoComplete="current-password" maxLength={128} />
              </label>
              <button type="submit" className={button} disabled={githubBusy || changing}>
                {user.github_login ? '解绑 GitHub' : '绑定 GitHub'}
              </button>
            </form>
          )}
          {githubFeedback && <div className="mt-2"><Result feedback={githubFeedback} /></div>}
        </section>

        <section id="password" className={panel} aria-labelledby="password-settings">
          <h2 id="password-settings" className="flex items-center gap-2 font-heading text-lg font-semibold text-white">
            <KeyRound className="h-5 w-5 text-violet-300" aria-hidden="true" />
            {security && !security.has_password ? '设置密码' : '修改密码'}
          </h2>
          <p className="mt-2 text-sm text-slate-300">保存新密码后，所有设备需要重新登录。</p>
          {!security && !securityError && <p role="status" className="mt-4 text-sm text-slate-300">正在加载密码状态…</p>}
          {security && (security.has_password || security.github_verified) && (
            <form onSubmit={changePassword} className="mt-4 space-y-4">
              {!security.github_verified && (
                <label className="block text-sm text-slate-200">
                  当前密码
                  <input type="password" className={field} name="current_password" autoComplete="current-password" required maxLength={128} />
                </label>
              )}
              <div className="grid gap-4 sm:grid-cols-2">
                <label className="block text-sm text-slate-200">
                  新密码
                  <input type="password" className={field} name="new_password" autoComplete="new-password" required minLength={6} maxLength={128} />
                </label>
                <label className="block text-sm text-slate-200">
                  确认新密码
                  <input type="password" className={field} name="confirm_password" autoComplete="new-password" required minLength={6} maxLength={128} />
                </label>
              </div>
              <button type="submit" className={primary} disabled={changing || githubBusy}>
                {changing ? '正在保存…' : '保存密码并重新登录'}
              </button>
            </form>
          )}
          {!security?.github_verified && user.github_login && authConfig.github_enabled && (
            <a className={`${button} mt-4`} href="/api/auth/github/start?mode=password">通过 GitHub 验证后设置密码</a>
          )}
          <div className="mt-2"><Result feedback={securityError} /></div>
        </section>
        <McpTokenSettings key={user.id} />
      </div>
    </main>
  );
}
