import { describe, expect, it, vi } from 'vitest';
import type {
  NimiAppScope,
  NimiAppSessionSnapshot,
  NimiShellElement,
} from '@nimiplatform/app-shell';
import {
  createNimiShellLifecycleController,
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
    webView: null,
    pendingRevocation: false,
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
    revoked: false,
    view: { viewKey: scope.viewKey, scope },
  };
}

describe('Homebox assistant lifecycle', () => {
  it('hydrates a connected Desktop editor, preserves its inventory draft during loss and clears private output on sign-out', () => {
    const target = Object.assign(new EventTarget(), { snapshot: makeDesktopConnectedSnapshot() });
    const onCancelInFlight = vi.fn();
    const onClearPrivateState = vi.fn();
    const controller = createNimiShellLifecycleController({ onCancelInFlight, onClearPrivateState });
    const detach = controller.attachToShell(target as unknown as NimiShellElement);
    expect(controller.getState()).toMatchObject({ phase: 'connected', viewKey: 'connection-1', hasLiveScope: true });
    target.snapshot = { ...target.snapshot, runtime: { status: 'recovering' }, view: null };
    target.dispatchEvent(new Event('nimi:state-change'));
    expect(controller.getState()).toMatchObject({ phase: 'disconnected', revocationLatched: false });
    expect(onCancelInFlight).toHaveBeenCalledTimes(1);
    expect(onClearPrivateState).not.toHaveBeenCalled();
    target.snapshot = makeDesktopConnectedSnapshot('connection-2');
    target.dispatchEvent(new Event('nimi:state-change'));
    expect(controller.getState().viewKey).toBe('connection-2');
    expect(onClearPrivateState).not.toHaveBeenCalled();
    target.snapshot = { ...target.snapshot, identity: { status: 'signed-out' }, runtime: { status: 'disconnected' }, view: null };
    target.dispatchEvent(new Event('nimi:state-change'));
    expect(onClearPrivateState).toHaveBeenCalledWith('signed-out');
    detach();
    target.snapshot = makeDesktopConnectedSnapshot();
    target.dispatchEvent(new Event('nimi:state-change'));
    expect(controller.getState().phase).toBe('signed-out');
  });

  it('clears private attachments once for an already-revoked session without a diagnostic code', () => {
    const target = Object.assign(new EventTarget(), {
      snapshot: { ...makeDesktopConnectedSnapshot(), view: null, revoked: true } as NimiAppSessionSnapshot,
    });
    const onClearPrivateState = vi.fn();
    const controller = createNimiShellLifecycleController({ onClearPrivateState });
    const detach = controller.attachToShell(target as unknown as NimiShellElement);
    expect(controller.getState()).toMatchObject({ phase: 'revoked', viewKey: null, hasLiveScope: false });
    target.dispatchEvent(new Event('nimi:state-change'));
    expect(onClearPrivateState).toHaveBeenCalledTimes(1);
    expect(onClearPrivateState).toHaveBeenCalledWith('revoked');
    target.snapshot = makeDesktopConnectedSnapshot('connection-2');
    target.dispatchEvent(new Event('nimi:state-change'));
    expect(controller.getState().phase).toBe('connected');
    detach();
  });
});
