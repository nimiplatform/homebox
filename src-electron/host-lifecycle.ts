export interface HomeboxSessionInvalidationCause {
  readonly reasonCode?: string;
  readonly retryable?: boolean;
}

export interface HomeboxBackendHandle {
  waitForPort(): Promise<number>;
  proxyRequest(pathname: string, search: string, request: Request): Promise<Response>;
  stop(): void;
}

export interface HomeboxWindowHandle {
  destroy(): void;
}

export interface HomeboxHostLifecycleOptions<
  TBackend extends HomeboxBackendHandle = HomeboxBackendHandle,
> {
  readonly createBackend: () => TBackend;
  readonly getAllWindows: () => readonly HomeboxWindowHandle[];
  readonly createMainWindow: () => Promise<void>;
  readonly onError?: (scope: string, error: unknown) => void;
}

export interface HomeboxHostLifecycle<
  TBackend extends HomeboxBackendHandle = HomeboxBackendHandle,
> {
  ensureBackend(): TBackend | undefined;
  getActiveBackend(): TBackend | undefined;
  stopBackend(): void;
  handleSessionInvalidated(cause?: HomeboxSessionInvalidationCause): void;
  handleSessionReady(): void;
  handleBeforeQuit(): void;
  isResettingRenderer(): boolean;
  isQuitting(): boolean;
  getInvalidationEpoch(): number;
}

export function createHomeboxHostLifecycle<
  TBackend extends HomeboxBackendHandle = HomeboxBackendHandle,
>(options: HomeboxHostLifecycleOptions<TBackend>): HomeboxHostLifecycle<TBackend> {
  let backend: TBackend | undefined;
  let resettingRenderer = false;
  let quitting = false;
  let invalidationEpoch = 0;

  const stopBackend = (): void => {
    const active = backend;
    backend = undefined;
    active?.stop();
  };

  const ensureBackend = (): TBackend | undefined => {
    if (quitting) {
      return undefined;
    }
    if (backend) {
      return backend;
    }
    const epoch = invalidationEpoch;
    const next = options.createBackend();
    if (quitting || epoch !== invalidationEpoch) {
      next.stop();
      return undefined;
    }
    backend = next;
    void next.waitForPort().catch((error: unknown) => {
      if (backend === next && !quitting && epoch === invalidationEpoch) {
        options.onError?.('homebox-backend', error);
      }
    });
    return next;
  };

  const handleSessionInvalidated = (_cause?: HomeboxSessionInvalidationCause): void => {
    // Unconditional teardown: never retain old backend workers or renderer windows
    // based on cause.retryable.
    invalidationEpoch += 1;
    stopBackend();

    if (quitting) {
      return;
    }
    const windows = options.getAllWindows();
    if (windows.length === 0) {
      return;
    }

    resettingRenderer = true;
    try {
      for (const win of windows) {
        win.destroy();
      }
      void options.createMainWindow().catch((error: unknown) => {
        options.onError?.('nimi-app-session-reset', error);
      });
    } finally {
      resettingRenderer = false;
    }
  };

  const handleSessionReady = (): void => {
    if (quitting) {
      return;
    }
    ensureBackend();
  };

  const handleBeforeQuit = (): void => {
    quitting = true;
    invalidationEpoch += 1;
    stopBackend();
  };

  return {
    ensureBackend,
    getActiveBackend: () => backend,
    stopBackend,
    handleSessionInvalidated,
    handleSessionReady,
    handleBeforeQuit,
    isResettingRenderer: () => resettingRenderer,
    isQuitting: () => quitting,
    getInvalidationEpoch: () => invalidationEpoch,
  };
}
