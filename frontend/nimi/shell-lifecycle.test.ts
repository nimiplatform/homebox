import { describe, expect, it, vi } from 'vitest';
import type {
  NimiAppScope,
  NimiAppSessionSnapshot,
  NimiShellElement,
  NimiShellEvents,
} from '@nimiplatform/app-shell';
import {
  REVOCATION_REASON_CODES,
  createNimiShellLifecycleController,
  isExplicitSignedOutSnapshot,
  isRevocationReasonCode,
  resolveUnifiedViewKey,
} from './shell-lifecycle.ts';

function makeScope(viewKey: string): NimiAppScope {
  const controller = new AbortController();
  return {
    client: {} as NimiAppScope['client'],
    features: {
      ai: true,
      modelSettings: true,
      storage: false,
      localAgents: false,
      agentManagement: false,
    } as unknown as NimiAppScope['features'],
    signal: controller.signal,
    viewKey,
  };
}

function makeDesktopConnectedSnapshot(connectionViewKey = 'connection-1', identityViewKey = 'identity-1'): NimiAppSessionSnapshot {
  const scope = makeScope(connectionViewKey);
  return {
    identity: {
      status: 'signed-in',
      user: { displayName: 'Alice', accountId: 'acct-1' },
      viewKey: identityViewKey,
      signal: new AbortController().signal,
    },
    runtime: {
      status: 'connected',
      scope,
      displayName: 'Primary PC',
    },
    busy: 'none',
    issue: null,
    pendingRevocation: false,
    webView: null,
  };
}

describe('Nimi app-shell@0.27.0 renderer lifecycle controller', () => {
  it('resolves unified viewKey precedence without comparing scope.viewKey vs webView/identity viewKey', () => {
    const scope = makeScope('connection-7');
    const desktopSnap = makeDesktopConnectedSnapshot('connection-7', 'identity-3');
    expect(
      resolveUnifiedViewKey({
        eventViewKey: 'ev-key',
        snapshot: { ...desktopSnap, webView: { viewKey: 'web-3-7', scope } },
        scope,
      }),
    ).toBe('ev-key');

    expect(
      resolveUnifiedViewKey({
        eventViewKey: null,
        snapshot: { ...desktopSnap, webView: { viewKey: 'web-3-7', scope } },
        scope,
      }),
    ).toBe('web-3-7');

    // Desktop has webView === null, so scope.viewKey wins cleanly and never touches identity.viewKey.
    expect(
      resolveUnifiedViewKey({
        eventViewKey: null,
        snapshot: desktopSnap,
        scope,
      }),
    ).toBe('connection-7');

    expect(
      resolveUnifiedViewKey({
        eventViewKey: null,
        snapshot: { ...desktopSnap, webView: null, runtime: { status: 'disconnected' } },
        scope: null,
      }),
    ).toBeNull();
  });

  it('recognizes all 6 canonical app-shell@0.27.0 REVOCATION_REASON_CODES and pendingRevocation', () => {
    const expectedCodes = [
      'RUNTIME_CLIENT_SOURCE_PAUSED',
      'RUNTIME_CLIENT_NOT_ADMITTED',
      'SOURCE_NOT_ALLOWED',
      'RUNTIME_CLIENT_CONTEXT_INVALID',
      'PRIMARY_RUNTIME_BINDING_CHANGED',
      'RUNTIME_CLIENT_SOURCE_CHANGED',
    ];
    expect(REVOCATION_REASON_CODES.size).toBe(6);
    for (const code of expectedCodes) {
      expect(isRevocationReasonCode(code)).toBe(true);

      const onCancel = vi.fn();
      const onClear = vi.fn();
      const ctrl = createNimiShellLifecycleController({
        onCancelInFlight: onCancel,
        onClearPrivateState: onClear,
      });
      ctrl.handleStateChange(makeDesktopConnectedSnapshot());

      const revokedSnap: NimiAppSessionSnapshot = {
        identity: { status: 'signed-in', user: { displayName: 'Alice' }, viewKey: 'identity-1', signal: new AbortController().signal },
        runtime: { status: 'unavailable' },
        busy: 'none',
        issue: { area: 'runtime', message: 'Revoked', reasonCode: code },
        pendingRevocation: false,
        webView: null,
      };
      const next = ctrl.handleStateChange(revokedSnap);
      expect(next.phase).toBe('revoked');
      expect(next.revocationLatched).toBe(true);
      expect(next.lastRevocationReasonCode).toBe(code);
      expect(onCancel).toHaveBeenCalled();
      expect(onClear).toHaveBeenCalledWith('revoked');
    }

    // pendingRevocation === true latches revocation even with no issue.reasonCode
    const onClearPending = vi.fn();
    const ctrlPending = createNimiShellLifecycleController({ onClearPrivateState: onClearPending });
    const pendingSnap: NimiAppSessionSnapshot = {
      identity: { status: 'signed-out' },
      runtime: { status: 'disconnected', reason: 'signed-out' },
      busy: 'sign-out',
      issue: null,
      pendingRevocation: true,
      webView: null,
    };
    const pendingState = ctrlPending.handleStateChange(pendingSnap);
    expect(pendingState.phase).toBe('revoked');
    expect(pendingState.revocationLatched).toBe(true);
    expect(onClearPending).toHaveBeenCalledWith('revoked');
  });

  it('preserves active revocationLatched on non-explicit identity: signed-out and ONLY clears on explicit runtime.reason === signed-out', () => {
    const onCancel = vi.fn();
    const onClear = vi.fn();
    const ctrl = createNimiShellLifecycleController({
      onCancelInFlight: onCancel,
      onClearPrivateState: onClear,
    });

    // 1. Start connected on Desktop (webView === null)
    const connectedSnap = makeDesktopConnectedSnapshot('connection-1', 'identity-1');
    const connectedScope = connectedSnap.runtime.status === 'connected' ? connectedSnap.runtime.scope : null;
    const s1 = ctrl.handleScopeChange(
      { scope: connectedScope, viewKey: 'connection-1', retained: false, reason: 'connected' },
      connectedSnap,
    );
    const s2 = ctrl.handleStateChange(connectedSnap);
    expect(s1).toEqual(s2);
    expect(s2.phase).toBe('connected');
    expect(s2.viewKey).toBe('connection-1');
    expect(s2.revocationLatched).toBe(false);

    // 2. Unexpected same-tick sign-out / revocation sequence:
    //    nimi:revoked -> nimi:scope-change(reason='revoked') -> same-tick nimi:state-change(identity='signed-out', runtime.reason=undefined)
    const unexpectedSignOutSnap: NimiAppSessionSnapshot = {
      identity: { status: 'signed-out' },
      runtime: { status: 'unavailable' },
      busy: 'none',
      issue: { area: 'runtime', message: 'Session ended unexpectedly', reasonCode: 'RUNTIME_UNAUTHENTICATED' },
      pendingRevocation: false,
      webView: null,
    };
    const r1 = ctrl.handleRevoked({ reasonCode: undefined }, unexpectedSignOutSnap);
    const r2 = ctrl.handleScopeChange(
      { scope: null, viewKey: null, retained: false, reason: 'revoked' },
      unexpectedSignOutSnap,
    );
    const r3 = ctrl.handleStateChange(unexpectedSignOutSnap);
    expect(r1.revocationLatched).toBe(true);
    expect(r2.revocationLatched).toBe(true);
    expect(r3.revocationLatched).toBe(true);
    expect(r2).toEqual(r3);
    expect(r3.phase).toBe('revoked');
    expect(r3.viewKey).toBeNull();
    expect(onClear).toHaveBeenCalledTimes(1);
    expect(onClear).toHaveBeenCalledWith('revoked');

    // 3. Another non-explicit signed-out snapshot (disconnected WITHOUT runtime.reason === 'signed-out') MUST preserve revocationLatched!
    const nonExplicitSignedOutSnap: NimiAppSessionSnapshot = {
      identity: { status: 'signed-out' },
      runtime: { status: 'disconnected' },
      busy: 'none',
      issue: null,
      pendingRevocation: false,
      webView: null,
    };
    expect(isExplicitSignedOutSnapshot(nonExplicitSignedOutSnap)).toBe(false);
    const r4 = ctrl.handleStateChange(nonExplicitSignedOutSnap);
    expect(r4.revocationLatched).toBe(true);
    expect(r4.phase).toBe('revoked');

    // 4. Explicit runtime.reason === 'signed-out' WITH a revocation issue.reasonCode MUST NOT clear revocationLatched!
    const signedOutWithRevocationIssue: NimiAppSessionSnapshot = {
      identity: { status: 'signed-out' },
      runtime: { status: 'disconnected', reason: 'signed-out' },
      busy: 'none',
      issue: { area: 'identity', message: 'Paused', reasonCode: 'RUNTIME_CLIENT_SOURCE_PAUSED' },
      pendingRevocation: false,
      webView: null,
    };
    expect(isExplicitSignedOutSnapshot(signedOutWithRevocationIssue)).toBe(false);
    const r5 = ctrl.handleStateChange(signedOutWithRevocationIssue);
    expect(r5.revocationLatched).toBe(true);
    expect(r5.phase).toBe('revoked');

    // 5. Explicit runtime.reason === 'signed-out' WITH pendingRevocation === false and no revocation issue CLEARS revocationLatched!
    const explicitSignedOutSnap: NimiAppSessionSnapshot = {
      identity: { status: 'signed-out' },
      runtime: { status: 'disconnected', reason: 'signed-out' },
      busy: 'none',
      issue: null,
      pendingRevocation: false,
      webView: null,
    };
    expect(isExplicitSignedOutSnapshot(explicitSignedOutSnap)).toBe(true);
    const r6 = ctrl.handleScopeChange(
      { scope: null, viewKey: null, retained: false, reason: 'signed-out' },
      explicitSignedOutSnap,
    );
    const r7 = ctrl.handleStateChange(explicitSignedOutSnap);
    expect(r6).toEqual(r7);
    expect(r7.revocationLatched).toBe(false);
    expect(r7.phase).toBe('signed-out');
    expect(r7.viewKey).toBeNull();
    expect(onClear).toHaveBeenLastCalledWith('signed-out');
  });

  it('keeps Desktop webView === null consistent across nimi:scope-change and same-tick nimi:state-change and preserves drafts on transient disconnect', () => {
    const onCancel = vi.fn();
    const onClear = vi.fn();
    const ctrl = createNimiShellLifecycleController({
      onCancelInFlight: onCancel,
      onClearPrivateState: onClear,
    });

    const connectedSnap = makeDesktopConnectedSnapshot('connection-4', 'identity-2');
    const connectedScope = connectedSnap.runtime.status === 'connected' ? connectedSnap.runtime.scope : null;

    const afterScope = ctrl.handleScopeChange(
      { scope: connectedScope, viewKey: 'connection-4', retained: false, reason: 'connected' },
      connectedSnap,
    );
    const afterState = ctrl.handleStateChange(connectedSnap);
    expect(afterScope).toEqual(afterState);
    expect(afterState.viewKey).toBe('connection-4');

    // Desktop transient disconnect (webView === null, signed-in, disconnected without revocation)
    const desktopDisconnectedSnap: NimiAppSessionSnapshot = {
      identity: connectedSnap.identity,
      runtime: { status: 'disconnected', reason: 'manual-disconnect' },
      busy: 'none',
      issue: null,
      pendingRevocation: false,
      webView: null,
    };
    const dScope = ctrl.handleScopeChange(
      { scope: null, viewKey: null, retained: false, reason: 'manual-disconnect' },
      desktopDisconnectedSnap,
    );
    const dState = ctrl.handleStateChange(desktopDisconnectedSnap);
    expect(dScope).toEqual(dState);
    expect(dState.phase).toBe('disconnected');
    expect(dState.viewKey).toBeNull();
    expect(dState.revocationLatched).toBe(false);
    // In-flight work canceled, but user's local inventory draft is NOT wiped!
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onClear).not.toHaveBeenCalled();
  });

  it('wires and detaches DOM listeners cleanly via attachToShell', () => {
    const listeners = new Map<string, Set<(ev: Event) => void>>();
    const connectedSnap = makeDesktopConnectedSnapshot('connection-9', 'identity-4');
    const fakeShell = {
      snapshot: connectedSnap,
      addEventListener: (type: string, fn: (ev: Event) => void) => {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type)!.add(fn);
      },
      removeEventListener: (type: string, fn: (ev: Event) => void) => {
        listeners.get(type)?.delete(fn);
      },
    } as unknown as NimiShellElement;

    const onClear = vi.fn();
    const ctrl = createNimiShellLifecycleController({ onClearPrivateState: onClear });
    const detach = ctrl.attachToShell(fakeShell);

    expect(ctrl.getState().phase).toBe('connected');
    expect(ctrl.getState().viewKey).toBe('connection-9');

    const revokedEvent = {
      detail: { reasonCode: 'RUNTIME_CLIENT_SOURCE_PAUSED' },
    } as NimiShellEvents['nimi:revoked'];
    for (const fn of listeners.get('nimi:revoked') ?? []) {
      fn(revokedEvent);
    }
    expect(ctrl.getState().phase).toBe('revoked');
    expect(ctrl.getState().revocationLatched).toBe(true);
    expect(onClear).toHaveBeenCalledWith('revoked');

    detach();
    expect(listeners.get('nimi:revoked')?.size ?? 0).toBe(0);
    expect(listeners.get('nimi:scope-change')?.size ?? 0).toBe(0);
    expect(listeners.get('nimi:state-change')?.size ?? 0).toBe(0);
  });
});
