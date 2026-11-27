/**
 * Input bridge modeled after KuroCat's `kuro-input` union/event-listener split:
 * platform input is normalized first, then the animation and score engine
 * consume the same small event contract.
 */

export type PianoInputEvent =
  | { kind: 'keyDown'; key: string; code: string; repeat?: boolean }
  | { kind: 'mouseMove'; nx: number; ny: number }
  | { kind: 'mouseDown'; button: 'left' | 'right'; nx?: number; ny?: number; local?: boolean };

export type PianoInputHandler = (event: PianoInputEvent) => void;

const EDITABLE_TAGS = new Set(['INPUT', 'TEXTAREA', 'SELECT', 'BUTTON']);

function isFormElement(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && EDITABLE_TAGS.has(target.tagName);
}

function isUiElement(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  return EDITABLE_TAGS.has(target.tagName) || Boolean(target.closest('.pet-hud'));
}

export function attachBrowserInput(
  canvas: HTMLCanvasElement,
  onEvent: PianoInputHandler,
  onDragStart?: () => void,
): void {
  let dragStart: { x: number; y: number; started: boolean } | null = null;

  const canvasNormalized = (event: PointerEvent): { nx: number; ny: number } | null => {
    const rect = canvas.getBoundingClientRect();
    if (rect.width < 1 || rect.height < 1) return null;
    return {
      nx: Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)),
      ny: Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height)),
    };
  };

  window.addEventListener('keydown', (event) => {
    const isTextInput =
      event.target instanceof HTMLElement &&
      (event.target.tagName === 'INPUT' || event.target.tagName === 'TEXTAREA' || event.target.tagName === 'SELECT');
    if ((event.key === ' ' || event.code === 'Space') && !isTextInput) {
      event.preventDefault();
    }
    if (event.repeat || event.metaKey || event.ctrlKey || event.altKey || isFormElement(event.target)) {
      return;
    }
    onEvent({ kind: 'keyDown', key: event.key, code: event.code, repeat: false });
  }, { capture: true, passive: false });

  window.addEventListener('pointermove', (event) => {
    if (dragStart && !dragStart.started) {
      if (Math.hypot(event.clientX - dragStart.x, event.clientY - dragStart.y) > 4) {
        dragStart.started = true;
        onDragStart?.();
      }
    }
    const pos = canvasNormalized(event);
    if (!pos) return;
    onEvent({
      kind: 'mouseMove',
      nx: pos.nx,
      ny: pos.ny,
    });
  }, { passive: true });

  window.addEventListener('pointerdown', (event) => {
    if (isUiElement(event.target)) return;
    if (event.button === 2) {
      const pos = canvasNormalized(event);
      onEvent({ kind: 'mouseDown', button: 'right', ...pos, local: true });
      return;
    }
    if (event.button === 0) {
      dragStart = { x: event.clientX, y: event.clientY, started: false };
    }
  }, { passive: true });

  window.addEventListener('pointerup', (event) => {
    if (event.button !== 0 || !dragStart) return;
    const wasDrag = dragStart.started;
    dragStart = null;
    if (!wasDrag && !isUiElement(event.target)) {
      const pos = canvasNormalized(event);
      onEvent({ kind: 'mouseDown', button: 'left', ...pos, local: true });
    }
  }, { passive: true });

  window.addEventListener('pointercancel', () => {
    dragStart = null;
  }, { passive: true });

  window.addEventListener('contextmenu', (event) => {
    if (!isUiElement(event.target)) event.preventDefault();
  });
}

export interface TauriBridgeCallbacks {
  onInput: PianoInputHandler;
  onSelectScore?: (scoreId: string) => void;
  onReset?: () => void;
}

/** Optional desktop bridge; no effect in an ordinary browser preview. */
export async function attachTauriInput(callbacks: TauriBridgeCallbacks): Promise<{
  cleanup: () => void;
  startDragging: () => void;
}> {
  const tauriWindow = window as Window & { __TAURI_INTERNALS__?: unknown };
  if (!tauriWindow.__TAURI_INTERNALS__) {
    return { cleanup: () => {}, startDragging: () => {} };
  }

  const [{ listen }, { getCurrentWindow }] = await Promise.all([
    import('@tauri-apps/api/event'),
    import('@tauri-apps/api/window'),
  ]);
  const currentWindow = getCurrentWindow();

  const unlisteners = await Promise.all([
    listen<PianoInputEvent>('piano-cat-input', ({ payload }) => {
      if (payload && typeof payload === 'object') callbacks.onInput(payload);
    }),
    listen<string>('piano-cat-select-score', ({ payload }) => {
      if (typeof payload === 'string') callbacks.onSelectScore?.(payload);
    }),
    listen('piano-cat-reset', () => {
      callbacks.onReset?.();
    }),
  ]);

  return {
    cleanup: () => {
      for (const unlisten of unlisteners) unlisten();
    },
    startDragging: () => {
      void currentWindow.startDragging();
    },
  };
}
