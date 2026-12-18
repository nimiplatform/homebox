export const HOMEBOX_LOCAL_TOKEN_KEY = 'hb.nimi.auth.token';
export const HOMEBOX_LOCAL_ATTACHMENT_TOKEN_KEY = 'hb.nimi.auth.attachment_token';
export const HOMEBOX_LOCAL_EXPIRES_AT_KEY = 'hb.nimi.auth.expires_at';

export interface StoredLocalSession {
  readonly token: string;
  readonly attachmentToken: string;
  readonly expiresAt: string;
}

export interface LocalSessionResult {
  readonly ready: boolean;
  readonly provisioned: boolean;
  readonly session?: StoredLocalSession;
}

interface LocalSessionApiPayload {
  readonly token?: string;
  readonly attachmentToken?: string;
  readonly expiresAt?: string;
}

function getStorage(): Storage | null {
  try {
    if (typeof globalThis.localStorage !== 'undefined') {
      return globalThis.localStorage;
    }
  } catch {
    // Storage unavailable in restricted environments.
  }
  return null;
}

export function normalizeBearerToken(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  return /^Bearer\s+/iu.test(trimmed) ? trimmed : `Bearer ${trimmed}`;
}

export function readStoredLocalSession(): StoredLocalSession | null {
  const storage = getStorage();
  if (!storage) return null;

  const token = storage.getItem(HOMEBOX_LOCAL_TOKEN_KEY) ?? '';
  if (!token.trim()) return null;

  const expiresAt = storage.getItem(HOMEBOX_LOCAL_EXPIRES_AT_KEY) ?? '';
  if (expiresAt) {
    const expiryMs = Date.parse(expiresAt);
    if (!Number.isNaN(expiryMs) && expiryMs <= Date.now() + 60_000) {
      return null;
    }
  }

  return {
    token: normalizeBearerToken(token),
    attachmentToken: storage.getItem(HOMEBOX_LOCAL_ATTACHMENT_TOKEN_KEY) ?? '',
    expiresAt,
  };
}

export function writeStoredLocalSession(session: StoredLocalSession): void {
  const storage = getStorage();
  if (!storage) return;
  storage.setItem(HOMEBOX_LOCAL_TOKEN_KEY, normalizeBearerToken(session.token));
  storage.setItem(HOMEBOX_LOCAL_ATTACHMENT_TOKEN_KEY, session.attachmentToken ?? '');
  if (session.expiresAt) {
    storage.setItem(HOMEBOX_LOCAL_EXPIRES_AT_KEY, session.expiresAt);
  } else {
    storage.removeItem(HOMEBOX_LOCAL_EXPIRES_AT_KEY);
  }
}

export function clearStoredLocalSession(): void {
  const storage = getStorage();
  if (!storage) return;
  storage.removeItem(HOMEBOX_LOCAL_TOKEN_KEY);
  storage.removeItem(HOMEBOX_LOCAL_ATTACHMENT_TOKEN_KEY);
  storage.removeItem(HOMEBOX_LOCAL_EXPIRES_AT_KEY);
}

/**
 * Ensures the embedded single-household SQLite Homebox backend has an active local
 * bearer + attachment session on cold launch so the user enters the Inventory Dashboard
 * directly with zero registration/login wall.
 */
export async function ensureLocalHomeboxSession(
  fetchImpl: typeof fetch = globalThis.fetch,
  options: { readonly force?: boolean } = {},
): Promise<LocalSessionResult> {
  if (!options.force) {
    const existing = readStoredLocalSession();
    if (existing) {
      return { ready: true, provisioned: false, session: existing };
    }
  }

  if (typeof fetchImpl !== 'function') {
    return { ready: false, provisioned: false };
  }

  try {
    const response = await fetchImpl('/api/v1/nimi/local-session', {
      method: 'POST',
      headers: {
        Accept: 'application/json',
      },
    });
    if (!response.ok) {
      return { ready: false, provisioned: false };
    }

    const payload = (await response.json()) as LocalSessionApiPayload;
    if (!payload?.token || typeof payload.token !== 'string') {
      return { ready: false, provisioned: false };
    }

    const session: StoredLocalSession = {
      token: normalizeBearerToken(payload.token),
      attachmentToken: typeof payload.attachmentToken === 'string' ? payload.attachmentToken : '',
      expiresAt: typeof payload.expiresAt === 'string' ? payload.expiresAt : '',
    };
    writeStoredLocalSession(session);
    return { ready: true, provisioned: true, session };
  } catch {
    return { ready: false, provisioned: false };
  }
}
