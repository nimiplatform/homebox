import type {
  NimiAppSessionSnapshot,
  NimiShellElement,
} from '@nimiplatform/app-shell';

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
  readonly hasLiveScope: boolean;
  readonly lastRevocationReasonCode: string | null;
}

export interface NimiShellLifecycleCallbacks {
  readonly onCancelInFlight?: () => void;
  readonly onClearPrivateState?: (reason: 'revoked' | 'signed-out') => void;
  readonly onStateChange?: (state: NimiShellLifecycleState) => void;
}

export function createNimiShellLifecycleController(callbacks: NimiShellLifecycleCallbacks = {}) {
  let state: NimiShellLifecycleState = {
    phase: 'checking', viewKey: null, revocationLatched: false,
    hasLiveScope: false, lastRevocationReasonCode: null,
  };
  let identityKey: string | null = null;

  const handleStateChange = ({ identity, runtime, view, revoked, issue }: NimiAppSessionSnapshot) => {
    const nextIdentity = identity.status === 'signed-in' ? identity.viewKey : null;
    const changedIdentity = identityKey !== null && nextIdentity !== identityKey;
    identityKey = nextIdentity;
    const phase = revoked ? 'revoked'
      : identity.status === 'signed-out' ? 'signed-out'
      : view?.scope ? 'connected'
      : identity.status === 'checking' ? 'checking'
      : runtime.status === 'unavailable' ? 'unavailable' : 'disconnected';
    const previous = state;
    const viewKey = revoked ? null : view?.viewKey ?? null;
    if (previous.phase === phase && previous.viewKey === viewKey && !changedIdentity) return;
    state = {
      phase, viewKey, revocationLatched: revoked,
      hasLiveScope: phase === 'connected',
      lastRevocationReasonCode: revoked ? issue?.reasonCode ?? null : null,
    };
    if (previous.hasLiveScope) callbacks.onCancelInFlight?.();
    if (revoked || phase === 'signed-out' || changedIdentity) {
      callbacks.onClearPrivateState?.(revoked ? 'revoked' : 'signed-out');
    }
    callbacks.onStateChange?.(state);
  };

  const attachToShell = (shell: NimiShellElement | null): (() => void) => {
    if (!shell) return () => undefined;
    const sync = () => handleStateChange(shell.snapshot);
    shell.addEventListener('nimi:state-change', sync);
    shell.addEventListener('nimi:ready', sync);
    if (shell.snapshot) sync();
    return () => {
      shell.removeEventListener('nimi:state-change', sync);
      shell.removeEventListener('nimi:ready', sync);
    };
  };

  return { getState: () => state, attachToShell };
}
