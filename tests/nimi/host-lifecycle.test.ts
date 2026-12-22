import { describe, expect, it, vi } from 'vitest';
import {
  createHomeboxHostLifecycle,
  type HomeboxBackendHandle,
  type HomeboxWindowHandle,
} from '../../src-electron/host-lifecycle.ts';

function makeMockBackend(port = 49152): HomeboxBackendHandle & { readonly stop: ReturnType<typeof vi.fn> } {
  return {
    waitForPort: vi.fn().mockResolvedValue(port),
    proxyRequest: vi.fn().mockResolvedValue(new Response('{}', { status: 200 })),
    stop: vi.fn(),
  };
}

function makeMockWindow(): HomeboxWindowHandle & { readonly destroy: ReturnType<typeof vi.fn> } {
  return {
    destroy: vi.fn(),
  };
}

describe('Homebox Electron host lifecycle & unconditional onSessionInvalidated', () => {
  it('unconditionally stops backend and resets windows even when cause.retryable is true', () => {
    const backends: Array<ReturnType<typeof makeMockBackend>> = [];
    const win1 = makeMockWindow();
    const win2 = makeMockWindow();
    let currentWindows: Array<ReturnType<typeof makeMockWindow>> = [win1, win2];
    const createMainWindow = vi.fn().mockImplementation(async () => {
      currentWindows = [makeMockWindow()];
    });

    const lifecycle = createHomeboxHostLifecycle({
      createBackend: () => {
        const b = makeMockBackend(49000 + backends.length);
        backends.push(b);
        return b;
      },
      getAllWindows: () => currentWindows,
      createMainWindow,
    });

    const firstBackend = lifecycle.ensureBackend();
    expect(firstBackend).toBe(backends[0]);
    expect(lifecycle.getActiveBackend()).toBe(firstBackend);

    // Retryable invalidation MUST NOT retain old backend or windows!
    lifecycle.handleSessionInvalidated({ reasonCode: 'runtime-reconnecting', retryable: true });

    expect(firstBackend?.stop).toHaveBeenCalledTimes(1);
    expect(lifecycle.getActiveBackend()).toBeUndefined();
    expect(win1.destroy).toHaveBeenCalledTimes(1);
    expect(win2.destroy).toHaveBeenCalledTimes(1);
    expect(createMainWindow).toHaveBeenCalledTimes(1);
    expect(lifecycle.isResettingRenderer()).toBe(false);

    // Fresh session ready spawns a brand new backend instance.
    lifecycle.handleSessionReady();
    expect(backends).toHaveLength(2);
    expect(lifecycle.getActiveBackend()).toBe(backends[1]);
    expect(lifecycle.getActiveBackend()).not.toBe(firstBackend);
  });

  it('unconditionally stops backend on non-retryable invalidation even when zero windows are open', () => {
    const backend = makeMockBackend();
    const createMainWindow = vi.fn().mockResolvedValue(undefined);

    const lifecycle = createHomeboxHostLifecycle({
      createBackend: () => backend,
      getAllWindows: () => [],
      createMainWindow,
    });

    lifecycle.ensureBackend();
    expect(lifecycle.getActiveBackend()).toBe(backend);

    lifecycle.handleSessionInvalidated({ reasonCode: 'session-revoked', retryable: false });

    expect(backend.stop).toHaveBeenCalledTimes(1);
    expect(lifecycle.getActiveBackend()).toBeUndefined();
    expect(createMainWindow).not.toHaveBeenCalled();
  });

  it('stops backend on before-quit and refuses to restart backend or recreate windows during shutdown', () => {
    const backend = makeMockBackend();
    const win = makeMockWindow();
    const createMainWindow = vi.fn().mockResolvedValue(undefined);

    const lifecycle = createHomeboxHostLifecycle({
      createBackend: () => backend,
      getAllWindows: () => [win],
      createMainWindow,
    });

    lifecycle.ensureBackend();
    lifecycle.handleBeforeQuit();

    expect(lifecycle.isQuitting()).toBe(true);
    expect(backend.stop).toHaveBeenCalledTimes(1);
    expect(lifecycle.getActiveBackend()).toBeUndefined();
    expect(lifecycle.ensureBackend()).toBeUndefined();

    lifecycle.handleSessionReady();
    expect(lifecycle.getActiveBackend()).toBeUndefined();

    lifecycle.handleSessionInvalidated({ reasonCode: 'session-invalid', retryable: false });
    expect(win.destroy).not.toHaveBeenCalled();
    expect(createMainWindow).not.toHaveBeenCalled();
  });
});
