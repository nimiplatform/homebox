import type {
  NimiAppScope,
  NimiAppSessionSnapshot,
  NimiScopeChangeReason,
  NimiShellElement,
  NimiShellEvents,
} from '@nimiplatform/app-shell';

/**
 * Canonical revocation / pause reason codes from `@nimiplatform/app-shell@0.27.0`.
 */
export const REVOCATION_REASON_CODES: ReadonlySet<string> = new Set([
  'RUNTIME_CLIENT_SOURCE_PAUSED',
  'RUNTIME_CLIENT_NOT_ADMITTED',
  'SOURCE_NOT_ALLOWED',
  'RUNTIME_CLIENT_CONTEXT_INVALID',
  'PRIMARY_RUNTIME_BINDING_CHANGED',
  'RUNTIME_CLIENT_SOURCE_CHANGED',
]);

export type NimiShellLifecyclePhase =
  | 'checking'
  | 'connected'
  | 'disconnected'
  | 'unavailable'
  | 'signed-out'
  | 'revoked';

export interface NimiShellLifecycleState {
  readonly phase: NimiShellLifecyclePhase;
  readonly viewKey: string | null;
  readonly revocationLatched: boolean;
  readonly hadConnectedSession: boolean;
  readonly hasLiveScope: boolean;
  readonly lastRevocationReasonCode: string | null;
}

export interface NimiShellLifecycleCallbacks {
  readonly onCancelInFlight?: () => void;
  readonly onClearPrivateState?: (reason: 'revoked' | 'signed-out') => void;
  readonly onStateChange?: (state: NimiShellLifecycleState) => void;
}

export function isRevocationReasonCode(reasonCode: string | null | undefined): boolean {
  return typeof reasonCode === 'string' && REVOCATION_REASON_CODES.has(reasonCode);
}

/**
 * Unified `viewKey` resolution across Desktop (`webView === null`) and Web:
 * `ev.detail.viewKey ?? snapshot?.webView?.viewKey ?? scope?.viewKey ?? null`.
 *
 * Never compares `scope.viewKey` (`connection-*`) against `webView.viewKey` or `identity.viewKey`.
 */
export function resolveUnifiedViewKey(options: {
  readonly eventViewKey?: string | null;
  readonly snapshot?: NimiAppSessionSnapshot | null;
  readonly scope?: NimiAppScope | null;
}): string | null {
  return (
    options.eventViewKey
    ?? options.snapshot?.webView?.viewKey
    ?? options.scope?.viewKey
    ?? null
  );
}

/**
 * Explicit user-initiated sign-out is ONLY recognized when `identity.status === 'signed-out'`,
 * `runtime.status === 'disconnected'`, `runtime.reason === 'signed-out'`,
 * `pendingRevocation === false`, and `issue.reasonCode` is not a revocation code.
 */
export function isExplicitSignedOutSnapshot(
  snapshot: NimiAppSessionSnapshot | null | undefined,
): boolean {
  if (!snapshot) {
    return false;
  }
  return (
    snapshot.identity.status === 'signed-out'
    && snapshot.runtime.status === 'disconnected'
    && snapshot.runtime.reason === 'signed-out'
    && !snapshot.pendingRevocation
    && !isRevocationReasonCode(snapshot.issue?.reasonCode)
  );
}

function activeScopeFromSnapshot(
  snapshot: NimiAppSessionSnapshot | null | undefined,
): NimiAppScope | null {
  if (!snapshot) {
    return null;
  }
  if (snapshot.runtime.status === 'connected') {
    return snapshot.runtime.scope;
  }
  return snapshot.webView?.scope ?? null;
}

function hasSnapshotRevocationSignal(
  snapshot: NimiAppSessionSnapshot | null | undefined,
): boolean {
  if (!snapshot) {
    return false;
  }
  return (
    snapshot.pendingRevocation === true
    || isRevocationReasonCode(snapshot.issue?.reasonCode)
  );
}

export interface NimiShellLifecycleController {
  getState(): NimiShellLifecycleState;
  handleRevoked(
    detail: NimiShellEvents['nimi:revoked']['detail'],
    snapshot?: NimiAppSessionSnapshot | null,
  ): NimiShellLifecycleState;
  handleScopeChange(
    detail: NimiShellEvents['nimi:scope-change']['detail'],
    snapshot?: NimiAppSessionSnapshot | null,
  ): NimiShellLifecycleState;
  handleStateChange(snapshot: NimiAppSessionSnapshot): NimiShellLifecycleState;
  attachToShell(shell: NimiShellElement | null): () => void;
}

export function createNimiShellLifecycleController(
  callbacks: NimiShellLifecycleCallbacks = {},
): NimiShellLifecycleController {
  let state: NimiShellLifecycleState = Object.freeze({
    phase: 'checking',
    viewKey: null,
    revocationLatched: false,
    hadConnectedSession: false,
    hasLiveScope: false,
    lastRevocationReasonCode: null,
  });

  const emitState = (next: NimiShellLifecycleState): NimiShellLifecycleState => {
    const changed = (
      next.phase !== state.phase
      || next.viewKey !== state.viewKey
      || next.revocationLatched !== state.revocationLatched
      || next.hadConnectedSession !== state.hadConnectedSession
      || next.hasLiveScope !== state.hasLiveScope
      || next.lastRevocationReasonCode !== state.lastRevocationReasonCode
    );
    state = Object.freeze(next);
    if (changed) {
      callbacks.onStateChange?.(state);
    }
    return state;
  };

  const applyRevocation = (
    reasonCode: string | null | undefined,
    snapshot?: NimiAppSessionSnapshot | null,
  ): NimiShellLifecycleState => {
    const wasRevoked = state.revocationLatched && state.phase === 'revoked';
    const nextReasonCode = reasonCode ?? snapshot?.issue?.reasonCode ?? state.lastRevocationReasonCode;
    callbacks.onCancelInFlight?.();
    const next = emitState({
      phase: 'revoked',
      viewKey: null,
      revocationLatched: true,
      hadConnectedSession: false,
      hasLiveScope: false,
      lastRevocationReasonCode: nextReasonCode ?? null,
    });
    if (!wasRevoked) {
      callbacks.onClearPrivateState?.('revoked');
    }
    return next;
  };

  const applyExplicitSignOut = (): NimiShellLifecycleState => {
    const wasSignedOut = !state.revocationLatched && state.phase === 'signed-out';
    callbacks.onCancelInFlight?.();
    const next = emitState({
      phase: 'signed-out',
      viewKey: null,
      revocationLatched: false,
      hadConnectedSession: false,
      hasLiveScope: false,
      lastRevocationReasonCode: null,
    });
    if (!wasSignedOut) {
      callbacks.onClearPrivateState?.('signed-out');
    }
    return next;
  };

  const handleRevoked = (
    detail: NimiShellEvents['nimi:revoked']['detail'],
    snapshot?: NimiAppSessionSnapshot | null,
  ): NimiShellLifecycleState => {
    return applyRevocation(detail.reasonCode, snapshot);
  };

  const handleScopeChange = (
    detail: NimiShellEvents['nimi:scope-change']['detail'],
    snapshot?: NimiAppSessionSnapshot | null,
  ): NimiShellLifecycleState => {
    const scope = detail.scope ?? null;
    const reason: NimiScopeChangeReason = detail.reason;
    const viewKey = resolveUnifiedViewKey({
      eventViewKey: detail.viewKey,
      snapshot,
      scope,
    });

    // 1. Revocation-first: pendingRevocation, canonical reason codes, or revoked event.
    if (reason === 'revoked' || hasSnapshotRevocationSignal(snapshot)) {
      return applyRevocation(snapshot?.issue?.reasonCode, snapshot);
    }

    // 2. Signed-out handling: ONLY explicit runtime.reason === 'signed-out' may clear an active revocation latch.
    if (reason === 'signed-out' || snapshot?.identity.status === 'signed-out') {
      if (isExplicitSignedOutSnapshot(snapshot)) {
        return applyExplicitSignOut();
      }
      // Non-explicit signed-out (e.g. unexpected session loss or snapshot without runtime.reason === 'signed-out'):
      // preserve an active revocation latch, and latch revocation if we previously had a connected session.
      if (state.revocationLatched || state.hadConnectedSession) {
        return applyRevocation(snapshot?.issue?.reasonCode, snapshot);
      }
      callbacks.onCancelInFlight?.();
      const wasSignedOut = state.phase === 'signed-out';
      const next = emitState({
        phase: 'signed-out',
        viewKey: null,
        revocationLatched: false,
        hadConnectedSession: false,
        hasLiveScope: false,
        lastRevocationReasonCode: null,
      });
      if (!wasSignedOut) {
        callbacks.onClearPrivateState?.('signed-out');
      }
      return next;
    }

    // 3. Connected with live scope (clears revocation latch on clean re-admission).
    if (scope !== null && reason === 'connected') {
      return emitState({
        phase: 'connected',
        viewKey,
        revocationLatched: false,
        hadConnectedSession: true,
        hasLiveScope: true,
        lastRevocationReasonCode: null,
      });
    }

    // 4. Preserve active revocation latch across any non-connected transition.
    if (state.revocationLatched) {
      callbacks.onCancelInFlight?.();
      return emitState({
        phase: 'revoked',
        viewKey: null,
        revocationLatched: true,
        hadConnectedSession: false,
        hasLiveScope: false,
        lastRevocationReasonCode: state.lastRevocationReasonCode,
      });
    }

    // 5. Transient disconnect / manual disconnect / Desktop runtime loss (scope === null):
    // Cancel in-flight Nimi operations while preserving user inventory drafts.
    callbacks.onCancelInFlight?.();
    const unavailable = snapshot?.runtime.status === 'unavailable' || snapshot?.identity.status === 'unavailable';
    return emitState({
      phase: unavailable ? 'unavailable' : 'disconnected',
      viewKey: detail.retained ? viewKey : null,
      revocationLatched: false,
      hadConnectedSession: state.hadConnectedSession,
      hasLiveScope: false,
      lastRevocationReasonCode: null,
    });
  };

  const handleStateChange = (snapshot: NimiAppSessionSnapshot): NimiShellLifecycleState => {
    const scope = activeScopeFromSnapshot(snapshot);
    const viewKey = resolveUnifiedViewKey({
      snapshot,
      scope,
    });

    // 1. Revocation-first: pendingRevocation or any of the 6 canonical revocation codes.
    if (hasSnapshotRevocationSignal(snapshot)) {
      return applyRevocation(snapshot.issue?.reasonCode, snapshot);
    }

    // 2. Identity signed-out: distinguish explicit runtime.reason === 'signed-out' vs non-explicit.
    if (snapshot.identity.status === 'signed-out') {
      if (isExplicitSignedOutSnapshot(snapshot)) {
        return applyExplicitSignOut();
      }
      // Preserve active revocationLatched on non-explicit identity: signed-out (same-tick unexpected sign-out
      // where runtime.reason !== 'signed-out'), and latch if a prior connected session dropped unexpectedly.
      if (state.revocationLatched || state.hadConnectedSession) {
        return applyRevocation(snapshot.issue?.reasonCode, snapshot);
      }
      callbacks.onCancelInFlight?.();
      const wasSignedOut = state.phase === 'signed-out';
      const next = emitState({
        phase: 'signed-out',
        viewKey: null,
        revocationLatched: false,
        hadConnectedSession: false,
        hasLiveScope: false,
        lastRevocationReasonCode: null,
      });
      if (!wasSignedOut) {
        callbacks.onClearPrivateState?.('signed-out');
      }
      return next;
    }

    // 3. Clean signed-in + connected session clears revocation latch.
    if (snapshot.identity.status === 'signed-in' && snapshot.runtime.status === 'connected' && scope !== null) {
      return emitState({
        phase: 'connected',
        viewKey,
        revocationLatched: false,
        hadConnectedSession: true,
        hasLiveScope: true,
        lastRevocationReasonCode: null,
      });
    }

    // 4. Preserve active revocation latch while not explicitly signed out and not freshly connected.
    if (state.revocationLatched) {
      callbacks.onCancelInFlight?.();
      return emitState({
        phase: 'revoked',
        viewKey: null,
        revocationLatched: true,
        hadConnectedSession: false,
        hasLiveScope: false,
        lastRevocationReasonCode: state.lastRevocationReasonCode,
      });
    }

    if (snapshot.identity.status === 'checking') {
      return emitState({
        phase: 'checking',
        viewKey: snapshot.webView?.viewKey ?? null,
        revocationLatched: false,
        hadConnectedSession: state.hadConnectedSession,
        hasLiveScope: false,
        lastRevocationReasonCode: null,
      });
    }

    // 5. Disconnected / recovering / connecting / unavailable (Desktop webView === null -> viewKey === null).
    if (state.hasLiveScope) {
      callbacks.onCancelInFlight?.();
    }
    const unavailable = snapshot.identity.status === 'unavailable' || snapshot.runtime.status === 'unavailable';
    return emitState({
      phase: unavailable ? 'unavailable' : 'disconnected',
      viewKey,
      revocationLatched: false,
      hadConnectedSession: state.hadConnectedSession,
      hasLiveScope: false,
      lastRevocationReasonCode: null,
    });
  };

  const attachToShell = (shell: NimiShellElement | null): (() => void) => {
    if (!shell) {
      return () => undefined;
    }

    if (shell.snapshot) {
      handleStateChange(shell.snapshot);
    }

    const onRevoked = (ev: NimiShellEvents['nimi:revoked']) => {
      handleRevoked(ev.detail, shell.snapshot);
    };
    const onScopeChange = (ev: NimiShellEvents['nimi:scope-change']) => {
      handleScopeChange(ev.detail, shell.snapshot);
    };
    const onStateChange = (ev: NimiShellEvents['nimi:state-change']) => {
      handleStateChange(ev.detail.snapshot);
    };

    shell.addEventListener('nimi:revoked', onRevoked);
    shell.addEventListener('nimi:scope-change', onScopeChange);
    shell.addEventListener('nimi:state-change', onStateChange);

    return () => {
      shell.removeEventListener('nimi:revoked', onRevoked);
      shell.removeEventListener('nimi:scope-change', onScopeChange);
      shell.removeEventListener('nimi:state-change', onStateChange);
    };
  };

  return {
    getState: () => state,
    handleRevoked,
    handleScopeChange,
    handleStateChange,
    attachToShell,
  };
}
