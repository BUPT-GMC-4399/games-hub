export interface UserPublic {
  id: string;
  username: string;
  display_name: string;
  bio: string;
  avatar_hue: number;
  avatar_version: string | null;
  is_admin: boolean;
  github_login: string | null;
  github_org_checked_at: string | null;
  can_access_private_space: boolean;
  created_at: string;
}

export interface PasswordStatus {
  has_password: boolean;
  github_verified: boolean;
}

export function avatarUrl(id: string, version: string | null): string | undefined {
  return version ? `/api/avatars/${id}?v=${version}` : undefined;
}

// Native-only GitHub handoff. Browser sign-in keeps /api/auth/github/start.
// The desktop application, never a web page, posts the verifier to /exchange.
export interface DesktopGitHubStart {
  port: number;
  state: string;
  code_challenge: string;
}

export interface DesktopCodeExchange {
  code: string;
  code_verifier: string;
}

export interface PublicAuthConfig {
  github_enabled: boolean;
  desktop_github_enabled: boolean;
  github_allow_registration: boolean;
  github_allowed_org: string;
  github_private_space_org: string;
}

export interface AdminSettings {
  github_oauth_enabled: boolean;
  github_allow_registration: boolean;
  github_client_id: string;
  has_github_client_secret: boolean;
  github_client_secret_hint: string;
  github_callback_url: string;
  github_allowed_org: string;
  github_private_space_org: string;
  suggested_callback_url: string;
  updated_at: string;
}

export interface UpdateAdminSettingsReq {
  github_oauth_enabled: boolean;
  github_allow_registration: boolean;
  github_client_id: string;
  github_client_secret?: string;
  clear_github_client_secret?: boolean;
  github_callback_url: string;
  github_allowed_org: string;
  github_private_space_org: string;
}

export type GameStatus = 'draft' | 'published';
export const AI_SLOP_CATEGORY = 'AI-Slop';

export type SpaceTag = 'normal' | 'restricted' | 'nsfw';
export type SpaceView = 'surface' | 'private' | 'all';

export type FeedbackKind = 'suggestion' | 'bug';

export interface RuntimeLog {
  level: 'info' | 'warn' | 'error';
  message: string;
  bundle_id: string;
  created_at: string;
}

export interface RuntimeEvent {
  kind: string;
  file?: string;
  line?: number;
  column?: number;
  exception?: string;
}

export interface GameFeedback {
  id: string;
  game_title: string;
  username: string;
  kind: FeedbackKind;
  description: string;
  created_at: string;
}

export interface FeedbackPage {
  items: GameFeedback[];
  has_more: boolean;
}

export const feedbackScreenshotUrl = (id: string) =>
  `/api/dashboard/feedback/${encodeURIComponent(id)}/screenshot`;

export interface OrgRepository {
  full_name: string;
  default_branch: string;
}

export interface OrgStatus {
  organization: string;
  can_create: boolean;
  repository: OrgRepository | null;
  source: {
    org_path: string;
    org_commit: string;
    auto_sync: boolean;
    checked_at: string | null;
    sync_error: string | null;
  } | null;
}

export interface GithubGameRepository {
  status: 'unlinked' | 'disabled' | 'ineligible' | 'pending' | 'invited' | 'expired' | 'ready' | 'restricted' | 'conflict' | 'failed';
  full_name: string | null;
  available: boolean;
}

export interface GithubGameRelease {
  status: 'inactive' | 'pending' | 'retrying' | 'published';
  release_url: string | null;
  can_rollback: boolean;
}

export interface ShowcaseFile {
  file: string;
  size: number;
  sha256: string;
}

export interface GameCardItem {
  id: string;
  slug: string;
  status: GameStatus;
  title: string;
  summary: string;
  kind: 'single_html' | 'zip_bundle' | 'windows_exe';
  windows_entry_file?: string;
  windows_size_bytes?: number;
  has_android?: boolean;
  category: string;
  tags: string[];
  space_tags: SpaceTag[];
  cover_file: string | null;
  entry_file: string;
  file_size_bytes: number;
  play_count: number;
  like_count: number;
  comment_count: number;
  liked_by_me: boolean;
  created_at: string;
  updated_at: string;
  author_id: string;
  author_username: string;
  author_display_name: string;
  author_avatar_hue: number;
  author_avatar_version: string | null;
  /** Versioned by both bundle and runtime. Keep relative navigation inside this directory. */
  play_url: string | null;
  cover_url: string | null;
}

export interface GameDetail extends GameCardItem {
  showcase?: {
    android: ShowcaseFile | null;
    trailer: ShowcaseFile | null;
    screenshots: ShowcaseFile[];
    release_version: string;
    release_notes: string;
    requirements: string;
  };
  description: string;
  author_bio: string;
  author_follower_count: number;
  author_followed_by_me: boolean;
}

export interface ManagedGame extends Omit<GameDetail, 'kind' | 'entry_file' | 'play_url'> {
  kind: GameCardItem['kind'] | null;
  entry_file: string | null;
  play_url: string | null;
}

export type ManagedGameCard = Pick<
  ManagedGame,
  'id' | 'title' | 'slug' | 'status' | 'kind' | 'category' | 'space_tags' | 'cover_url' | 'updated_at'
>;

export interface EventInput {
  title: string;
  kind: 'game_jam' | 'event';
  theme: string;
  description: string;
  rules: string;
  starts_at: string;
  ends_at: string;
  published: boolean;
}

export interface HubEvent extends EventInput {
  id: string;
  phase: 'upcoming' | 'active' | 'ended';
  participant_count: number;
  submission_count: number;
  joined: boolean;
}

export interface EventSubmission {
  game_id: string;
  slug: string;
  title: string;
  category: string;
  cover_url: string | null;
  author_username: string;
  author_display_name: string;
}

export interface EventDetail extends HubEvent {
  submissions: EventSubmission[];
  my_game_id: string | null;
}

export interface AdminEventDetail extends EventDetail {
  participants: {
    user_id: string;
    username: string;
    display_name: string;
    joined_at: string;
    hidden_submission: boolean;
  }[];
}

export interface CommentItem {
  id: string;
  game_id: string;
  body: string;
  created_at: string;
  user_id: string;
  username: string;
  display_name: string;
  avatar_hue: number;
  avatar_version: string | null;
}

export interface ProfileData {
  user: UserPublic;
  follower_count: number;
  following_count: number;
  game_count: number;
  total_plays: number;
  total_likes: number;
  is_following: boolean;
  games: GameCardItem[];
  liked_games: GameCardItem[];
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function formatRelativeTime(iso: string): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000));
  if (diffSec < 60) return '刚刚';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)} 小时前`;
  if (diffSec < 86400 * 30) return `${Math.floor(diffSec / 86400)} 天前`;
  return new Date(iso).toLocaleDateString('zh-CN');
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    credentials: 'same-origin',
    ...init,
  });
  if (res.status === 204) return undefined as T;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error((data as { error?: string }).error || `请求失败 (${res.status})`);
  }
  return data as T;
}

export function nativeUrl(game: GameCardItem) {
  const name = game.kind === 'windows_exe' ? game.entry_file : game.windows_entry_file;
  if (!name || !/^[0-9a-f]{64}\.exe$/.test(name)) return null;
  return `/api/native/${game.id}/${name.slice(0, 64)}`;
}

export const showcaseUrl = (id: string, asset: ShowcaseFile) =>
  `/api/showcase/${id}/${encodeURIComponent(asset.file)}`;
export interface UploadLimits {
  zip_mib: number | null;
  unpacked_mib: number;
  zip_files: number;
  gzip_html_mib: number;
  exe_mib: number | null;
  html_mib: number | null;
  cover_mib: number | null;
  apk_mib: number;
  trailer_mib: number;
  screenshot_mib: number;
  mcp_file_mib: number;
  mcp_request_mib: number;
}
export const MAX_SCREENSHOTS = 8;

export interface McpToken {
  id: string;
  name: string;
  expires_at: string;
}

export type GameSaveProgress =
  | { stage: 'preparing' }
  | { stage: 'uploading'; percent?: number }
  | { stage: 'saving' };

async function sendGameForm(
  url: string,
  method: 'POST' | 'PATCH',
  form: FormData,
  limits: UploadLimits,
  onProgress: (progress: GameSaveProgress) => void,
): Promise<ManagedGame> {
  const game = form.get('game_file');
  const maxGame = game instanceof File && /\.exe$/i.test(game.name) ? limits.exe_mib
    : game instanceof File && /\.zip$/i.test(game.name) ? limits.zip_mib : limits.html_mib;
  const files = [
    ['game_file', /\.(html?|zip|exe)$/i, 'HTML、ZIP 或 EXE 游戏文件', maxGame],
    ['windows_file', /\.exe$/i, 'Windows EXE 文件', limits.exe_mib],
    ['cover_file', /\.(png|jpe?g|webp|gif)$/i, 'PNG、JPG、WebP 或 GIF 封面图片', limits.cover_mib],
    ['android_file', /\.apk$/i, 'Android APK', limits.apk_mib],
    ['trailer_file', /\.mp4$/i, 'MP4 预告片', limits.trailer_mib],
    ['screenshot_file', /\.(png|jpe?g|webp)$/i, 'PNG、JPG 或 WebP 宣传图', limits.screenshot_mib],
  ] as const;
  for (const [key, pattern, label, max] of files) {
    for (const asset of form.getAll(key)) {
      if (!(asset instanceof File) || !pattern.test(asset.name)) {
        throw new Error(`请选择${label}。`);
      }
      if (!asset.size) throw new Error(`文件“${asset.name}”不能为空。`);
      if (max !== null && asset.size > max * 1024 ** 2) {
        throw new Error(`请选择不超过 ${max} MiB 的${label}。`);
      }
    }
  }
  const hasFiles = files.some(([key]) => form.has(key));
  const html = game instanceof File && /\.html?$/i.test(game.name);
  if (html && game.size >= 256 * 1024 && game.size <= limits.gzip_html_mib * 1024 ** 2 && typeof CompressionStream === 'function') {
    onProgress({ stage: 'preparing' });
    let compressed: Blob | undefined;
    try {
      compressed = await new Response(game.stream().pipeThrough(new CompressionStream('gzip'))).blob();
    } catch {
      // File uploads also work when compression is unavailable or fails.
    }
    if (compressed && compressed.size <= game.size * 0.9) {
      form.set('game_html_gzip', compressed, `${game.name}.gz`);
      form.delete('game_file');
    }
  }

  onProgress(hasFiles ? { stage: 'uploading' } : { stage: 'saving' });
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    if (hasFiles) {
      xhr.upload.onprogress = ({ lengthComputable, loaded, total }) => {
        if (lengthComputable && total > 0) {
          onProgress({ stage: 'uploading', percent: Math.floor(100 * loaded / total) });
        }
      };
      xhr.upload.onload = () => onProgress({ stage: 'saving' });
    }
    xhr.open(method, url);
    xhr.responseType = 'json';
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300 && xhr.response) {
        resolve(xhr.response as ManagedGame);
      } else if (xhr.status === 502 || xhr.status === 504) {
        reject(new Error(`上传或保存时与服务器的连接中断 (${xhr.status})，请先检查「我的看板」再重试。`));
      } else {
        reject(new Error(xhr.response?.error || `保存失败 (${xhr.status})`));
      }
    };
    xhr.onerror = () => reject(new Error('网络连接中断，请先检查「我的看板」再重试。'));
    xhr.onabort = () => reject(new Error('已取消上传。'));
    xhr.send(form);
  });
}

export interface HistoryPage {
  items: { game_id: string; slug: string; title: string; plays: number; last_played_at: string }[];
  has_more: boolean;
}

export type PlayerKind = 'save' | 'custom';
export interface PlayerSlot {
  slot: string;
  version: string;
  updated_at: string;
  bytes: number;
}

export const api = {
  listEvents: () => request<HubEvent[]>('/api/events'),
  getEvent: (id: string) => request<EventDetail>(`/api/events/${encodeURIComponent(id)}`),
  setEventRegistration: (id: string, join: boolean) =>
    request<void>(`/api/events/${encodeURIComponent(id)}/join`, { method: join ? 'PUT' : 'DELETE' }),
  submitEventGame: (id: string, gameId: string) =>
    request<void>(`/api/events/${encodeURIComponent(id)}/submission`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ game_id: gameId }),
    }),
  withdrawEventGame: (id: string) =>
    request<void>(`/api/events/${encodeURIComponent(id)}/submission`, { method: 'DELETE' }),
  listAdminEvents: () => request<HubEvent[]>('/api/admin/events'),
  getAdminEvent: (id: string) => request<AdminEventDetail>(`/api/admin/events/${encodeURIComponent(id)}`),
  saveAdminEvent: (id: string | undefined, payload: EventInput) =>
    request<{ id: string }>(id ? `/api/admin/events/${encodeURIComponent(id)}` : '/api/admin/events', {
      method: id ? 'PUT' : 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),
  deleteAdminEvent: (id: string) =>
    request<void>(`/api/admin/events/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  removeEventSubmission: (id: string, gameId: string) =>
    request<void>(`/api/admin/events/${encodeURIComponent(id)}/submissions/${encodeURIComponent(gameId)}`, { method: 'DELETE' }),
  removeHiddenSubmission: (id: string, userId: string) =>
    request<void>(`/api/admin/events/${encodeURIComponent(id)}/participants/${encodeURIComponent(userId)}/submission`, { method: 'DELETE' }),
  authConfig: () => request<PublicAuthConfig>('/api/auth/config'),
  me: () => request<{ user: UserPublic | null }>('/api/auth/me'),
  register: (payload: { username: string; display_name?: string; password: string }) =>
    request<{ user: UserPublic }>('/api/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),
  login: (payload: { username: string; password: string }) =>
    request<{ user: UserPublic }>('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),
  logout: () => request<{ user: null }>('/api/auth/logout', { method: 'POST' }),
  updateMe: (payload: { display_name?: string; bio?: string; avatar_hue?: number }) =>
    request<{ user: UserPublic }>('/api/auth/me', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),
  uploadAvatar: (png: Blob) =>
    request<UserPublic>('/api/auth/avatar', {
      method: 'PUT',
      headers: { 'Content-Type': 'image/png' },
      body: png,
    }),
  removeAvatar: () => request<UserPublic>('/api/auth/avatar', { method: 'DELETE' }),
  listMcpTokens: () => request<McpToken[]>('/api/auth/mcp-tokens'),
  createMcpToken: (name: string) =>
    request<{ info: McpToken; token: string }>('/api/auth/mcp-tokens', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name }),
    }),
  revokeMcpToken: (id: string) =>
    request<void>(`/api/auth/mcp-tokens/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  passwordStatus: () => request<PasswordStatus>('/api/auth/password'),
  changePassword: (payload: { current_password?: string; new_password: string }) =>
    request<void>('/api/auth/password', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),
  linkGithub: (password: string) =>
    request<{ url: string }>('/api/auth/github/link', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password }),
    }),
  unlinkGithub: (password: string) =>
    request<UserPublic>('/api/auth/github/unlink', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password }),
    }),
  history: (offset: number, signal: AbortSignal) =>
    request<HistoryPage>(`/api/dashboard/history?offset=${offset}`, { signal }),
  playerData: <T = unknown>(gameId: string, playerId: string | null, body: string, signal?: AbortSignal, share?: 'confirmed') =>
    request<T>(`/api/player-data/${encodeURIComponent(gameId)}`, {
      method: 'POST', signal, body,
      headers: {
        'Content-Type': 'application/json',
        ...(playerId ? { 'X-Games-Hub-Player': playerId } : {}),
        ...(share === 'confirmed' ? { 'X-Games-Hub-Share-Confirmed': '1' } : {}),
      },
    }),
  dashboard: () => request<GameCardItem[]>('/api/dashboard'),
  gameFeedback: (gameId: string, offset: number) => {
    const query = new URLSearchParams({ offset: String(offset) });
    if (gameId) query.set('game_id', gameId);
    return request<FeedbackPage>(`/api/dashboard/feedback?${query}`);
  },
  submitFeedback: (gameId: string, kind: FeedbackKind, description: string, screenshot?: Blob) => {
    const body = new FormData();
    body.set('kind', kind);
    body.set('description', description);
    if (screenshot) body.set('screenshot', screenshot, 'game.png');
    return request<void>(`/api/feedback/${encodeURIComponent(gameId)}`, {
      method: 'POST',
      headers: { 'X-Games-Hub-Feedback': '1' },
      body,
    });
  },
  getAdminSettings: () => request<AdminSettings>('/api/admin/settings'),
  updateAdminSettings: (payload: UpdateAdminSettingsReq) =>
    request<AdminSettings>('/api/admin/settings', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),
  listAdminUsers: () => request<UserPublic[]>('/api/admin/users'),
  updateUserRole: (id: string, is_admin: boolean) =>
    request<UserPublic>(`/api/admin/users/${encodeURIComponent(id)}/role`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ is_admin }),
    }),
  listGames: (params: Record<string, string | number | boolean | undefined>) => {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== '' && (v !== 'all' || k === 'space')) qs.set(k, String(v));
    }
    const q = qs.toString();
    return request<{ items: GameCardItem[]; total: number }>(`/api/games${q ? `?${q}` : ''}`);
  },
  getGame: (slug: string) => request<GameDetail>(`/api/games/${encodeURIComponent(slug)}`),
  listMyGames: () => request<ManagedGameCard[]>('/api/my-games'),
  getMyGame: (id: string) => request<ManagedGame>(`/api/my-games/${encodeURIComponent(id)}`),
  uploadLimits: () => request<UploadLimits>('/api/upload-limits', { cache: 'no-store' }),
  orgStatus: (id: string) => request<OrgStatus>('/api/my-games/' + encodeURIComponent(id) + '/org-source'),
  orgEntries: () => request<string[]>('/api/github/org-repository/entries'),
  createOrgRepo: () => request<OrgRepository>('/api/github/org-repository', {
    method: 'POST', headers: { 'X-Games-Hub-Repository': '1' },
  }),
  detachOrgRepo: () => request<void>('/api/github/org-repository', { method: 'DELETE' }),
  adminOrgRepo: (id: string) => request<OrgRepository | null>('/api/admin/users/' + encodeURIComponent(id) + '/org-repository'),
  assignOrgRepo: (id: string, repository: string) =>
    request<OrgRepository>('/api/admin/users/' + encodeURIComponent(id) + '/org-repository', {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ repository }),
    }),
  removeOrgRepo: (id: string) =>
    request<void>('/api/admin/users/' + encodeURIComponent(id) + '/org-repository', { method: 'DELETE' }),
  syncOrgGame: (id: string, path: string, auto_sync: boolean) =>
    request<void>('/api/my-games/' + encodeURIComponent(id) + '/org-source', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path, auto_sync }),
    }),
  toggleOrgSync: (id: string, auto_sync: boolean) =>
    request<void>('/api/my-games/' + encodeURIComponent(id) + '/org-source', {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ auto_sync }),
    }),
  githubGameRepository: () => request<GithubGameRepository>('/api/github/game-repository'),
  githubGameRelease: (id: string) =>
    request<GithubGameRelease>(`/api/my-games/${encodeURIComponent(id)}/github-release`),
  rollbackGameBundle: (id: string) =>
    request<void>(`/api/my-games/${encodeURIComponent(id)}/rollback`, { method: 'POST' }),
  uploadGame: (formData: FormData, limits: UploadLimits, onProgress: (progress: GameSaveProgress) => void) =>
    sendGameForm('/api/games', 'POST', formData, limits, onProgress),
  updateMyGame: (id: string, formData: FormData, limits: UploadLimits, onProgress: (progress: GameSaveProgress) => void) =>
    sendGameForm(`/api/my-games/${encodeURIComponent(id)}`, 'PATCH', formData, limits, onProgress),
  deleteMyGame: (id: string) =>
    request<void>(`/api/my-games/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  deleteGame: (slug: string) =>
    request<void>(`/api/games/${encodeURIComponent(slug)}`, { method: 'DELETE' }),
  recordPlay: (slug: string, playUrl?: string | null) =>
    request<{ play_count: number; runtime_ticket: string | null }>(`/api/games/${encodeURIComponent(slug)}/play`, {
      method: 'POST',
      headers: { 'X-Games-Hub-Runtime': playUrl?.split('/')[2] ?? '' },
    }),
  reportRuntime: (ticket: string, events: RuntimeEvent[]) =>
    request<void>('/api/runtime-logs', {
      method: 'POST',
      keepalive: true,
      credentials: 'omit',
      headers: { 'Content-Type': 'application/json', 'X-Games-Hub-Runtime': ticket },
      body: JSON.stringify(events),
    }),
  runtimeLogs: (id: string, signal?: AbortSignal) =>
    request<RuntimeLog[]>(`/api/my-games/${encodeURIComponent(id)}/runtime-logs`, { signal }),
  multiplayerTicket: (slug: string, signal: AbortSignal) =>
    request<{ ticket: string; voice_ticket: string }>(`/api/games/${encodeURIComponent(slug)}/multiplayer-ticket`, {
      method: 'POST',
      headers: { 'X-Games-Hub-Multiplayer': '1' },
      signal,
    }),
  toggleLike: (slug: string) =>
    request<{ liked: boolean; like_count: number }>(`/api/games/${encodeURIComponent(slug)}/like`, {
      method: 'POST',
    }),
  listComments: (slug: string) =>
    request<CommentItem[]>(`/api/games/${encodeURIComponent(slug)}/comments`),
  createComment: (slug: string, body: string) =>
    request<CommentItem>(`/api/games/${encodeURIComponent(slug)}/comments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ body }),
    }),
  deleteComment: (id: string) =>
    request<void>(`/api/comments/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  getProfile: (username: string) =>
    request<ProfileData>(`/api/users/${encodeURIComponent(username)}`),
  toggleFollow: (username: string) =>
    request<{ following: boolean; follower_count: number }>(
      `/api/users/${encodeURIComponent(username)}/follow`,
      { method: 'POST' },
    ),
};
