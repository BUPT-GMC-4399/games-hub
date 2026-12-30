import { useLayoutEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  Bot,
  Download,
  Check,
  FileCode2,
  Film,
  FolderArchive,
  Heart,
  Maximize2,
  Minimize2,
  Pencil,
  Play,
  RotateCcw,
  Share2,
  Terminal,
  Trash2,
  UserCheck,
  UserPlus,
} from 'lucide-react';
import {
  AI_SLOP_CATEGORY,
  api,
  avatarUrl,
  formatBytes,
  nativeUrl,
  showcaseUrl,
  formatRelativeTime,
  type GameCardItem,
  type GameDetail,
  type UserPublic,
} from '../api';
import { GameComments } from '../components/GameComments';
import { PlatformDownload } from '../components/PlatformDownload';
import { GameGallery } from '../components/GameGallery';
import { PlayConsole } from '../components/PlayConsole';
import { Avatar } from '../components/Navbar';
import { RoomVoice } from '../components/RoomVoice';
import { GameRecorder, supportsRecording } from '../components/GameRecorder';
import { listenForPlayerData, type SharePrompt } from '../playerData';
import { ShareDialog } from '../components/ShareDialog';
import { listenForRuntimeEvents } from '../runtime';
import { listenForAssets } from '../playAssets';
import {
  lockGameKeyboard,
  shouldBlockBrowserShortcut,
  unlockGameKeyboard,
} from '../playShortcuts';
import { bindDesktopPlayer, sendDesktop } from '../desktopPlayer';

interface PlayPageProps {
  desktop?: boolean;
  slug: string;
  card?: GameCardItem;
  user: UserPublic | null;
  authStatus: 'loading' | 'ready' | 'failed';
  onNavigate: (path: string) => void;
  onOpenAuth: (mode: 'login' | 'register') => void;
  onEditGame: (game: GameDetail) => void;
  refreshKey: number;
}

export function PlayPage({
  desktop = false,
  slug,
  card,
  user,
  authStatus,
  onNavigate,
  onOpenAuth,
  onEditGame,
  refreshKey,
}: PlayPageProps) {
  const [game, setGame] = useState<GameDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [iframeKey, setIframeKey] = useState(0);
  const [voiceTicket, setVoiceTicket] = useState<string | null>(null);
  const [recordingSession, setRecordingSession] = useState(0);
  const [accountEpoch, setAccountEpoch] = useState(0);
  const authLoading = authStatus === 'loading';
  const account = useRef<string | null | undefined>(user?.id);
  const accessedGuestLocal = useRef(false);
  const [sharePrompt, setSharePrompt] = useState<SharePrompt | null>(null);
  const [initialAuth] = useState(() => {
    let resolve!: () => void;
    const ready = new Promise<void>(done => { resolve = done; });
    return { ready, resolve };
  });
  const loadingAccount = useRef(authLoading);
  const [expanded, setExpanded] = useState(false);
  const [nativeFullscreen, setNativeFullscreen] = useState(false);
  const [gameFocused, setGameFocused] = useState(false);
  const [consoleOpen, setConsoleOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const [pendingAction, setPendingAction] = useState(false);
  const [actionError, setActionError] = useState('');
  const stageRef = useRef<HTMLDivElement>(null);
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const playRequest = useRef<ReturnType<typeof api.recordPlay> | null>(null);
  const detailRequest = useRef<Promise<GameDetail> | null>(null);
  const stageGame = game ?? card;
  const aiSlop = stageGame?.category === AI_SLOP_CATEGORY;
  const cataloguePath = aiSlop ? '/ai-slop' : '/';
  const catalogueLabel = aiSlop ? '返回 AI-Slop' : '返回广场';
  const playUrl = stageGame?.play_url;

  useLayoutEffect(() => {
    let cancelled = false;
    setError(null);
    detailRequest.current = api.getGame(slug);
    detailRequest.current
      .then((detail) => {
        if (cancelled) return;
        setGame(detail);
        if (detail.play_url && !playRequest.current) {
          playRequest.current = api.recordPlay(slug, detail.play_url);
          playRequest.current
            .then(({ play_count }) => {
              if (!cancelled) {
                setGame((prev) => (prev ? { ...prev, play_count } : prev));
              }
            })
            .catch(() => {});
        }
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : '加载游戏失败');
      });
    return () => {
      cancelled = true;
    };
  }, [slug, refreshKey]);

  useLayoutEffect(() => {
    const frame = iframeRef.current;
    if (!frame || !playUrl || error) return;
    // A cached game card can start the iframe before the server confirms its version.
    return listenForRuntimeEvents(frame, async () => {
      const detail = await detailRequest.current;
      if (detail?.play_url !== playUrl) return null;
      return (await playRequest.current)?.runtime_ticket;
    });
  }, [playUrl, iframeKey, error, accountEpoch]);

  useLayoutEffect(() => {
    const frame = iframeRef.current;
    if (!frame || !playUrl || error) return;
    return listenForAssets(frame, playUrl, () => detailRequest.current);
  }, [playUrl, iframeKey, error, accountEpoch]);

  useLayoutEffect(() => {
    const frame = iframeRef.current;
    if (!frame || !playUrl || error) return;
    return listenForPlayerData(frame, playUrl, () => detailRequest.current, async (isLocal, signal) => {
      // A game can load its save before the navbar has resolved /auth/me.
      if (loadingAccount.current) await initialAuth.ready;
      signal.throwIfAborted();
      // Bind guest access when we capture the identity. Game details may
      // still be loading when the player signs in from a cached game card.
      if (isLocal && account.current === null) accessedGuestLocal.current = true;
      return account.current;
    }, setSharePrompt);
  }, [playUrl, iframeKey, error, accountEpoch, initialAuth]);

  // Reload on logout/account switch. On guest sign-in, reload only games
  // already using local data so guest drafts never become account drafts.
  useLayoutEffect(() => {
    const next = authStatus === 'ready' ? user?.id ?? null : undefined;
    if ((account.current || accessedGuestLocal.current) && account.current !== next) {
      accessedGuestLocal.current = false;
      setAccountEpoch(epoch => epoch + 1);
    }
    // Signing in during a guest session refreshes the detail. Count this
    // player's first visit even if the guest visit was already recorded.
    if (user && !loadingAccount.current && account.current !== user.id) playRequest.current = null;
    account.current = next;
    loadingAccount.current = authLoading;
    if (!authLoading) initialAuth.resolve();
  }, [user?.id, authLoading, authStatus, initialAuth]);

  useLayoutEffect(() => {
    setVoiceTicket(null);
    setRecordingSession(0);
    if (!playUrl || error) return;
    const controller = new AbortController();
    let requesting = false;

    async function issueTicket(event: MessageEvent) {
      if (event.origin !== 'null' || event.source !== iframeRef.current?.contentWindow ||
          event.data?.type !== 'games-hub:multiplayer-ticket' || event.ports.length !== 1) return;

      const [port] = event.ports;
      if (requesting) {
        port.postMessage({ ok: false, error: '票据请求正在处理' });
        port.close();
        return;
      }

      requesting = true;
      try {
        // The cached frame may be ready before the server confirms the current bundle.
        const detail = await detailRequest.current;
        if (controller.signal.aborted || detail?.play_url !== playUrl) return;
        const { ticket, voice_ticket } = await api.multiplayerTicket(slug, controller.signal);
        if (controller.signal.aborted) return;
        setVoiceTicket(voice_ticket);
        const url = new URL('/multiplayer/ws', window.location.href);
        url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
        // The successful multiplayer ticket has already authenticated the player.
        const recording = supportsRecording();
        if (recording) setRecordingSession((session) => session + 1);
        port.postMessage({ ok: true, ticket, url: url.href, voice: Boolean(voice_ticket), recording });
      } catch (error) {
        if (!controller.signal.aborted) {
          port.postMessage({ ok: false, error: error instanceof Error ? error.message : '无法连接联机服务' });
        }
      } finally {
        requesting = false;
        port.close();
      }
    }

    window.addEventListener('message', issueTicket);
    return () => {
      window.removeEventListener('message', issueTicket);
      controller.abort();
    };
  }, [slug, playUrl, iframeKey, error, accountEpoch]);

  async function handleLike() {
    if (!game || pendingAction) return;
    if (!user) {
      onOpenAuth('login');
      return;
    }
    setPendingAction(true);
    setActionError('');
    try {
      const res = await api.toggleLike(game.slug);
      setGame((current) => current && { ...current, liked_by_me: res.liked, like_count: res.like_count });
    } catch {
      setActionError('更新点赞失败，请重试');
    } finally {
      setPendingAction(false);
    }
  }

  async function handleFollow() {
    if (!game || pendingAction) return;
    if (!user) {
      onOpenAuth('login');
      return;
    }
    setPendingAction(true);
    setActionError('');
    try {
      const res = await api.toggleFollow(game.author_username);
      setGame((current) => current && ({
        ...current,
        author_followed_by_me: res.following,
        author_follower_count: res.follower_count,
      }));
    } catch {
      setActionError('更新关注失败，请重试');
    } finally {
      setPendingAction(false);
    }
  }

  async function handleDeleteGame() {
    if (!game || pendingAction) return;
    if (!window.confirm(`确定永久删除作品「${game.title}」吗？此操作不可撤销。`)) return;
    setPendingAction(true);
    setActionError('');
    try {
      await api.deleteGame(game.slug);
      onNavigate(cataloguePath);
    } catch {
      setActionError('删除作品失败，请重试');
    } finally {
      setPendingAction(false);
    }
  }

  function focusGame() {
    requestAnimationFrame(() => {
      if (!document.querySelector('dialog[open]')) iframeRef.current?.contentWindow?.focus();
    });
  }

  function exitNativeFullscreen() {
    if (document.fullscreenElement) {
      void document.exitFullscreen?.().catch(() => {});
    }
  }

  useLayoutEffect(() => {
    const frame = iframeRef.current;
    if (desktop && frame && playUrl && !error) {
      return bindDesktopPlayer(frame, () => setConsoleOpen(true));
    }
  }, [desktop, playUrl, iframeKey, error, accountEpoch]);

  function toggleExpandedOnly() {
    if (desktop) {
      sendDesktop({ type: 'expand' });
      return;
    }
    setExpanded((current) => !current);
    focusGame();
  }

  function toggleFullscreen() {
    const stage = stageRef.current;
    if (document.fullscreenElement) {
      exitNativeFullscreen();
      setExpanded(false);
      focusGame();
      return;
    }
    if (expanded) {
      setExpanded(false);
      focusGame();
      return;
    }
    setExpanded(true);
    if (stage?.requestFullscreen) {
      void stage.requestFullscreen().catch(() => {
        // Fall back to viewport CSS expansion if native fullscreen is unavailable.
      });
    }
    focusGame();
  }

  function closeConsole() {
    setConsoleOpen(false);
    focusGame();
  }

  useLayoutEffect(() => {
    const native = window.matchMedia('(display-mode: fullscreen)');
    // The browser can consume F11 before delivering a keydown to the page.
    const syncFullscreen = () => {
      const inElementFs = !!stageRef.current && document.fullscreenElement === stageRef.current;
      setNativeFullscreen(inElementFs);
      setExpanded(inElementFs || native.matches);
    };
    syncFullscreen();
    native.addEventListener('change', syncFullscreen);
    document.addEventListener('fullscreenchange', syncFullscreen);
    return () => {
      native.removeEventListener('change', syncFullscreen);
      document.removeEventListener('fullscreenchange', syncFullscreen);
    };
  }, []);

  // Lock disruptive browser-reserved keys (e.g. Ctrl+W) while in native fullscreen
  // with no modal dialog open, and immediately release when leaving gameplay.
  useLayoutEffect(() => {
    const blockedByDialog = consoleOpen || !!sharePrompt;
    if (!nativeFullscreen || blockedByDialog || error) {
      unlockGameKeyboard();
      return;
    }
    let active = true;
    const syncLock = () => {
      if (!active) return;
      if (document.hidden) unlockGameKeyboard();
      else void lockGameKeyboard();
    };
    syncLock();
    document.addEventListener('visibilitychange', syncLock);
    window.addEventListener('focus', syncLock);
    return () => {
      active = false;
      document.removeEventListener('visibilitychange', syncLock);
      window.removeEventListener('focus', syncLock);
      unlockGameKeyboard();
    };
  }, [nativeFullscreen, consoleOpen, sharePrompt, error]);

  // In windowed mode browsers forbid blocking Ctrl+W via preventDefault; prompt
  // before unload only while the player is actively focused inside the game frame.
  useLayoutEffect(() => {
    if (error || !playUrl) return;
    const onFocusIn = () => {
      setGameFocused(document.activeElement === iframeRef.current);
    };
    const onPointerDown = (event: PointerEvent) => {
      if (event.target !== iframeRef.current) setGameFocused(false);
    };
    const onVisibility = () => {
      if (document.hidden) setGameFocused(false);
    };
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      if (document.querySelector('dialog[open]')) return;
      if (gameFocused || document.activeElement === iframeRef.current) {
        event.preventDefault();
        event.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    document.addEventListener('focusin', onFocusIn, true);
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('beforeunload', onBeforeUnload);
      document.removeEventListener('focusin', onFocusIn, true);
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [error, playUrl, gameFocused]);

  useLayoutEffect(() => {
    if (error) return;
    function handleKey(event: KeyboardEvent) {
      if (event.isComposing ||
          document.querySelector('dialog[open]:not([aria-labelledby="console-title"])')) return;
      if (!event.ctrlKey && !event.altKey && !event.metaKey) {
        if (event.key === 'F11' && !event.shiftKey) {
          if (!event.repeat) toggleExpandedOnly();
          return;
        }
        if (playUrl && event.code === 'Backquote' && event.shiftKey) {
          if (!consoleOpen && event.target instanceof HTMLElement &&
              (event.target.isContentEditable || event.target.matches('input, textarea'))) return;
          event.preventDefault();
          if (event.repeat) return;
          if (consoleOpen) closeConsole();
          else setConsoleOpen(true);
          return;
        }
      }
      if (!consoleOpen && !sharePrompt &&
          (gameFocused || expanded || document.activeElement === iframeRef.current) &&
          shouldBlockBrowserShortcut(event)) {
        event.preventDefault();
      }
    }
    function handleGameMessage(event: MessageEvent) {
      const frame = iframeRef.current;
      if (!frame || event.origin !== 'null' || event.source !== frame.contentWindow) return;
      if (event.data?.type === 'games-hub:focus' && typeof event.data.active === 'boolean') {
        setGameFocused(event.data.active);
        return;
      }
      if (document.activeElement !== frame || document.querySelector('dialog[open]')) return;
      if (event.data?.type === 'games-hub:fullscreen') toggleExpandedOnly();
      if (event.data?.type === 'games-hub:console') setConsoleOpen(true);
    }
    window.addEventListener('keydown', handleKey, true);
    window.addEventListener('message', handleGameMessage);
    return () => {
      window.removeEventListener('keydown', handleKey, true);
      window.removeEventListener('message', handleGameMessage);
    };
  }, [playUrl, error, consoleOpen, sharePrompt, gameFocused, expanded]);

  function handleShare() {
    navigator.clipboard
      ?.writeText(window.location.href)
      .then(() => {
        setCopied(true);
        setTimeout(() => setCopied(false), 1800);
      })
      .catch(() => {});
  }

  if (desktop && (error || !stageGame || !playUrl)) {
    return <main role="status" className="grid h-dvh place-items-center bg-(--color-background) text-sm text-slate-300">
      {error || (stageGame ? '此作品没有网页版本，请从游戏库下载 Windows 版。' : '正在加载游戏…')}
    </main>;
  }

  if (!stageGame && !error) {
    return (
      <main className="mx-auto max-w-7xl px-4 py-8 sm:px-6">
        <div role="status" className="hub-panel aspect-video w-full animate-pulse">
          <span className="sr-only">正在加载游戏…</span>
        </div>
      </main>
    );
  }

  if (error || !stageGame) {
    return (
      <main className="mx-auto max-w-3xl px-4 py-16 text-center">
        <p role="alert" className="text-rose-300">{error || '未找到该游戏作品'}</p>
        <button
          type="button"
          onClick={() => onNavigate(cataloguePath)}
          className="hub-btn hub-primary mt-4"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          {catalogueLabel}
        </button>
      </main>
    );
  }

  const stage = (
    <div
      ref={stageRef}
      data-expanded={desktop || expanded}
      className="game-stage relative flex flex-col overflow-hidden rounded-2xl border border-(--color-border) bg-black shadow-xl shadow-black/25"
    >
      <iframe
        ref={iframeRef}
        onLoad={desktop ? () => sendDesktop({ type: 'ready' }) : undefined}
        key={`${stageGame.play_url}-${iframeKey}-${accountEpoch}`}
        src={stageGame.play_url ?? undefined}
        title={stageGame.title}
        sandbox="allow-scripts allow-pointer-lock allow-forms allow-downloads"
        allow="fullscreen; gamepad"
        className="block aspect-video max-h-[74dvh] min-h-[min(15rem,55dvh)] w-full border-0 bg-black sm:min-h-[min(23.75rem,65dvh)]"
      />
      {!desktop && expanded && (
        <div className="absolute right-3 top-3 flex gap-2 rounded-xl border border-white/15 bg-black/70 p-1 text-white opacity-80 transition-opacity hover:opacity-100 focus-within:opacity-100">
          <button type="button" aria-label="运行时控制台" title="运行时控制台 (Shift + `)"
            onMouseDown={(event) => event.preventDefault()} onClick={() => setConsoleOpen(true)}
            className="grid size-11 place-items-center rounded-lg hover:bg-white/15"><Terminal className="size-4" aria-hidden /></button>
          <button type="button" aria-label="退出全屏游玩" title="退出全屏游玩 (F11)" onClick={toggleFullscreen}
            className="grid size-11 place-items-center rounded-lg hover:bg-white/15"><Minimize2 className="size-4" aria-hidden /></button>
        </div>
      )}
      {!!recordingSession && game && game.play_url === playUrl && (
        <GameRecorder key={recordingSession} frame={iframeRef} title={game.title} />
      )}
      {voiceTicket && (
        <RoomVoice key={voiceTicket} ticket={voiceTicket} frame={iframeRef} />
      )}
      {sharePrompt && <ShareDialog prompt={sharePrompt} />}
      {consoleOpen && (
        <PlayConsole
          key={`${stageGame.play_url}:${stageGame.category}`}
          game={stageGame}
          frame={iframeRef}
          signedIn={!!user}
          onLogin={() => {
            exitNativeFullscreen();
            onOpenAuth('login');
          }}
          onClose={closeConsole}
        />
      )}
    </div>
  );
  if (desktop) return stage;

  const native = stageGame.kind === 'windows_exe';
  const download = nativeUrl(stageGame);
  const info = game?.showcase;
  const apk = info?.android;
  const androidDownload = apk && <PlatformDownload key={apk.file} game={stageGame} android={apk}
    href={showcaseUrl(stageGame.id, apk)} signedIn={!!user} onLogin={() => onOpenAuth('login')} />;
  const isOwner = user?.id === stageGame.author_id;
  const isSingle = stageGame.kind === 'single_html';

  return (
    <main className="mx-auto max-w-7xl px-4 pb-16 pt-5 sm:px-6">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => onNavigate(cataloguePath)}
          className="inline-flex min-h-11 items-center gap-2 pr-2 text-sm font-medium text-slate-300 hover:text-violet-200"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          {catalogueLabel}
        </button>
        {(info?.trailer || !!info?.screenshots.length) && (
          <button type="button" aria-controls="game-gallery"
            className="hub-btn mr-auto px-3"
            onClick={() => {
              const gallery = document.getElementById('game-gallery');
              gallery?.focus({ preventScroll: true });
              gallery?.scrollIntoView({ block: 'center' });
            }}>
            <Film size={15} aria-hidden />{info.trailer ? (info.screenshots.length ? '预告片与截图' : '查看预告片') : '查看宣传图'}
          </button>
        )}

        {!native && <div className="flex flex-wrap items-center gap-2">
          {download && <PlatformDownload key={download} game={stageGame} href={download}
            signedIn={!!user} onLogin={() => onOpenAuth('login')} />}
          {androidDownload}
          <button
            type="button"
            onClick={() => setIframeKey((k) => k + 1)}
            className="hub-btn px-3"
          >
            <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
            重开
          </button>
          <button
            type="button"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => setConsoleOpen(true)}
            aria-haspopup="dialog"
            title="运行时控制台 (Shift + `)"
            className="hub-btn px-3"
          >
            <Terminal className="size-4" aria-hidden />
            控制台 <kbd className="hidden text-violet-300 sm:inline">Shift + `</kbd>
          </button>
          <button
            type="button"
            onClick={toggleFullscreen}
            aria-keyshortcuts="F11"
            title="全屏游玩并在支持 Keyboard Lock 的浏览器中锁定 Ctrl+W 等快捷键"
            className="hub-btn hub-primary px-3"
          >
            <Maximize2 className="h-3.5 w-3.5" aria-hidden="true" />
            全屏游玩 <kbd className="hidden text-violet-100 sm:inline">F11</kbd>
          </button>
        </div>}
      </div>

      {native ? (
        <section className="hub-panel flex flex-col gap-6 p-5 sm:flex-row sm:items-center sm:p-8">
          {stageGame.cover_url && <img className="aspect-video w-full rounded-xl object-cover sm:w-64" src={stageGame.cover_url} alt="" />}
          <div className="min-w-0 flex-1 space-y-3">
            <p className="hub-eyebrow">WINDOWS · EXE · {formatBytes(stageGame.file_size_bytes)}</p>
            <h1 className="hub-title wrap-anywhere">{stageGame.title}</h1>
            <p className="text-sm leading-6 text-slate-300">可在桌面端游戏库中下载并加入频道语音。EXE 会在本机运行，请核实作者和文件来源。</p>
            <div className="break-all font-mono text-xs text-slate-400">SHA-256 · {stageGame.entry_file.slice(0, 64)}</div>
            <div className="flex flex-wrap items-center gap-3">
              {user && download ? <a href={download} download className="hub-btn hub-primary">
                <Download size={18} />下载 Windows 版</a> :
                <button disabled={!!user} onClick={() => onOpenAuth('login')} className="hub-btn hub-primary">{user ? '下载暂不可用' : '登录后下载'}</button>}
              {androidDownload}
            </div>
          </div>
        </section>
      ) : stage}
      {/* Title, Actions, Creator & Comments */}
      {actionError && <p role="alert" className="mt-4 rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-sm text-rose-200">{actionError}</p>}
      {game && <div className="mt-6 grid min-w-0 grid-cols-1 gap-5">
        <div className="min-w-0 space-y-5">
          <div className="hub-panel p-4 sm:p-6">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  {aiSlop && (
                    <span className="inline-flex items-center gap-1 rounded-full border border-violet-400/35 bg-violet-500/15 px-2.5 py-0.5 text-xs font-semibold text-violet-200">
                      <Bot size={14} aria-hidden />AI-Slop
                    </span>
                  )}
                  <span
                    className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                      isSingle
                        ? 'border border-emerald-400/35 bg-emerald-500/15 text-emerald-200'
                        : 'border border-amber-400/35 bg-amber-500/15 text-amber-200'
                    }`}
                  >
                    {native ? <Download size={14} /> : isSingle ? (
                      <FileCode2 className="h-3 w-3" aria-hidden="true" />
                    ) : (
                      <FolderArchive className="h-3 w-3" aria-hidden="true" />
                    )}
                    {native ? 'Windows EXE' : isSingle ? '单 HTML' : 'ZIP 工程'} · {formatBytes(game.file_size_bytes)}
                  </span>
                  <span className="text-xs text-slate-400">
                    更新于 {formatRelativeTime(game.updated_at)}
                  </span>
                  {info?.release_version && <span className="wrap-anywhere text-xs text-violet-200">版本 {info.release_version}</span>}
                </div>
                {!native && <h1 className="hub-title mt-3 wrap-anywhere">{game.title}</h1>}
                {game.summary && <p className="mt-2 leading-7 text-slate-300">{game.summary}</p>}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={handleLike}
                  aria-label={`点赞 (${game.like_count})`}
                  aria-pressed={game.liked_by_me}
                  disabled={pendingAction}
                  className="hub-btn font-mono-num hover:border-rose-400/45 aria-pressed:border-rose-400/50 aria-pressed:bg-rose-500/20 aria-pressed:text-rose-200"
                >
                  <Heart
                    className={`h-4 w-4 ${game.liked_by_me ? 'fill-current text-rose-400' : 'text-rose-400'}`}
                    aria-hidden="true"
                  />
                  {game.like_count}
                </button>

                {!native && <span className="font-mono-num inline-flex min-h-11 items-center gap-1.5 px-2 text-sm text-slate-300">
                  <Play className="h-4 w-4 text-violet-300" aria-hidden="true" />
                  <span className="sr-only">游玩次数</span>
                  {game.play_count}
                </span>}

                <button
                  type="button"
                  onClick={handleShare}
                  className="hub-btn"
                >
                  {copied ? (
                    <>
                      <Check className="h-4 w-4 text-emerald-400" aria-hidden="true" />
                      已复制链接
                    </>
                  ) : (
                    <>
                      <Share2 className="h-4 w-4" aria-hidden="true" />
                      分享
                    </>
                  )}
                </button>

                {isOwner && (
                  <>
                    <button
                      type="button"
                      onClick={() => onEditGame(game)}
                      className="hub-btn"
                    >
                      <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                      管理作品
                    </button>
                    <button
                      type="button"
                      onClick={handleDeleteGame}
                      disabled={pendingAction}
                      aria-label="删除作品"
                      className="hub-btn hub-danger size-11 p-0"
                    >
                      <Trash2 className="h-4 w-4" aria-hidden="true" />
                    </button>
                  </>
                )}
              </div>
            </div>

            {game.description && (
              <div className="mt-4 whitespace-pre-wrap border-t border-violet-300/12 pt-4 text-sm leading-6 text-slate-300">
                {game.description}
              </div>
            )}

            {info?.release_notes && <section className="mt-4 border-t border-violet-300/12 pt-4">
              <h2 className="text-sm font-semibold text-white">更新说明</h2>
              <p className="mt-2 wrap-anywhere whitespace-pre-wrap text-sm leading-6 text-slate-300">{info.release_notes}</p>
            </section>}
            {info?.requirements && <section className="mt-4 border-t border-violet-300/12 pt-4">
              <h2 className="text-sm font-semibold text-white">运行要求</h2>
              <p className="mt-2 wrap-anywhere whitespace-pre-wrap text-sm leading-6 text-slate-300">{info.requirements}</p>
            </section>}
            {game.event_tags?.map(event => <a key={event.id} href={`/events/${event.id}`}
              className="mt-2 inline-flex min-h-11 max-w-full items-center wrap-anywhere rounded-lg bg-teal-400/10 px-3 text-sm text-teal-200 hover:underline">
              #{event.title}
            </a>)}
            {game.tags.length > 0 && (
              <div className="mt-4 flex flex-wrap gap-2">
                {game.tags.map((tag) => (
                  <span key={tag} className="max-w-full wrap-anywhere rounded-full bg-violet-400/10 px-3 py-1 text-xs text-violet-200">
                    #{tag}
                  </span>
                ))}
              </div>
            )}
          </div>


        </div>

        {/* Creator and playback guidance */}
        <aside className="grid min-w-0 gap-4 lg:grid-cols-2">
          <div className="hub-panel p-5">
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={() => onNavigate(`/u/${game.author_username}`)}
                className="grid min-h-11 min-w-11 place-items-center rounded-full"
                aria-label={`查看 ${game.author_display_name} 的主页`}
              >
                <Avatar name={game.author_display_name} hue={game.author_avatar_hue} src={avatarUrl(game.author_id, game.author_avatar_version)} size="md" />
              </button>
              <div className="min-w-0 flex-1">
                <button
                  type="button"
                  onClick={() => onNavigate(`/u/${game.author_username}`)}
                  className="block max-w-full truncate font-heading text-base font-semibold text-slate-100 hover:text-violet-300"
                >
                  {game.author_display_name}
                </button>
                <p className="truncate text-xs text-slate-400">
                  @{game.author_username} ·{' '}
                  <span className="font-mono-num">{game.author_follower_count}</span> 位关注者
                </p>
              </div>
            </div>

            {game.author_bio && (
              <p className="mt-3 text-sm leading-6 text-slate-300">{game.author_bio}</p>
            )}

            <div className="mt-4 flex gap-2">
              {!isOwner && (
                <button
                  type="button"
                  onClick={handleFollow}
                  aria-pressed={game.author_followed_by_me}
                  disabled={pendingAction}
                  className={`hub-btn flex-1 ${game.author_followed_by_me ? '' : 'hub-primary'}`}
                >
                  {game.author_followed_by_me ? (
                    <>
                      <UserCheck className="h-4 w-4" aria-hidden="true" />
                      已关注
                    </>
                  ) : (
                    <>
                      <UserPlus className="h-4 w-4" aria-hidden="true" />
                      关注作者
                    </>
                  )}
                </button>
              )}
              <button
                type="button"
                onClick={() => onNavigate(`/u/${game.author_username}`)}
                className="hub-btn flex-1"
              >
                查看主页
              </button>
            </div>
          </div>

          <div className="hub-panel p-5 text-sm leading-6 text-slate-400">
            {native ? <>
              <div className="font-semibold text-slate-200">运行前检查</div>
              <p className="mt-1">Windows 程序可以访问本机文件。请只运行可信作者的作品。文件指纹用于核对下载内容，不能保证程序安全。</p>
            </> : <>
              <h2 className="font-semibold text-slate-200">试玩快捷键</h2>
              <dl className="my-3 grid grid-cols-[1fr_auto] gap-2 text-slate-300">
                <dt>切换全屏</dt><dd><kbd>F11</kbd></dd>
                <dt>{aiSlop ? '提交建议' : '提交建议或报告 Bug'}</dt><dd><kbd>Shift + `</kbd></dd>
              </dl>
              <p>网页版在隔离沙盒中运行，无法读取你的登录态。</p>
            </>}
          </div>
        </aside>
        <div className="min-w-0 space-y-5">
          <GameGallery key={`gallery-${game.id}`} game={game} />
          <GameComments
            key={game.id}
            slug={game.slug}
            authorId={game.author_id}
            userId={user?.id}
            onOpenLogin={() => onOpenAuth('login')}
            onNavigate={onNavigate}
          />
        </div>
      </div>}
    </main>
  );
}
