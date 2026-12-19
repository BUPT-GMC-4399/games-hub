export const GAME_LOCKED_KEYS = [
  'KeyW', 'KeyA', 'KeyS', 'KeyD',
  'KeyQ', 'KeyE', 'KeyR', 'KeyT', 'KeyF', 'KeyG', 'KeyH', 'KeyJ', 'KeyK', 'KeyL',
  'KeyN', 'KeyO', 'KeyP', 'KeyU',
  'Tab', 'Space',
  'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight',
  'F5',
] as const;

const CTRL_BLOCKED_CODES = new Set([
  'KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyR', 'KeyT', 'KeyN',
  'KeyF', 'KeyG', 'KeyH', 'KeyJ', 'KeyK', 'KeyL', 'KeyO', 'KeyP', 'KeyU',
  'Tab', 'Equal', 'Minus', 'Digit0', 'NumpadAdd', 'NumpadSubtract', 'Numpad0',
]);

const CTRL_SHIFT_BLOCKED_CODES = new Set(['KeyW', 'KeyT', 'KeyN', 'KeyR']);
const ALT_BLOCKED_CODES = new Set(['ArrowLeft', 'ArrowRight', 'Home']);
const PLAIN_BLOCKED_KEYS = new Set(['F1', 'F3', 'F5', 'F6', 'F7', 'Tab']);

export interface ShortcutEventLike {
  isTrusted?: boolean;
  isComposing?: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  key: string;
  code: string;
  target?: unknown;
}

export function isEditableTarget(target: unknown): boolean {
  if (!target || typeof target !== 'object') return false;
  const el = target as { isContentEditable?: boolean; tagName?: string; matches?: (selector: string) => boolean };
  if (el.isContentEditable) return true;
  if (typeof el.matches === 'function') {
    return el.matches('input, textarea, select');
  }
  const tag = typeof el.tagName === 'string' ? el.tagName.toUpperCase() : '';
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
}

export function shouldBlockBrowserShortcut(event: ShortcutEventLike): boolean {
  if (event.isTrusted === false || event.isComposing) return false;
  if (isEditableTarget(event.target)) return false;

  const primary = event.ctrlKey || event.metaKey;
  if (primary && !event.altKey) {
    if (event.shiftKey) return CTRL_SHIFT_BLOCKED_CODES.has(event.code);
    return CTRL_BLOCKED_CODES.has(event.code);
  }
  if (event.altKey && !primary) {
    return ALT_BLOCKED_CODES.has(event.code);
  }
  if (!primary && !event.altKey) {
    return PLAIN_BLOCKED_KEYS.has(event.key);
  }
  return false;
}

interface KeyboardLockApi {
  lock?: (keyCodes?: readonly string[]) => Promise<void>;
  unlock?: () => void;
}

export async function lockGameKeyboard(nav: { keyboard?: KeyboardLockApi } | undefined = typeof navigator !== 'undefined' ? navigator as { keyboard?: KeyboardLockApi } : undefined): Promise<boolean> {
  const keyboard = nav?.keyboard;
  if (!keyboard || typeof keyboard.lock !== 'function') return false;
  try {
    await keyboard.lock(GAME_LOCKED_KEYS);
    return true;
  } catch {
    return false;
  }
}

export function unlockGameKeyboard(nav: { keyboard?: KeyboardLockApi } | undefined = typeof navigator !== 'undefined' ? navigator as { keyboard?: KeyboardLockApi } : undefined): void {
  try {
    nav?.keyboard?.unlock?.();
  } catch {
    // Ignore unsupported or already-unlocked states.
  }
}
