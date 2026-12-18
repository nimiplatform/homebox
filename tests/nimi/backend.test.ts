import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  HomeboxBackend,
  NIMI_READY_PREFIX,
  buildHomeboxBackendEnv,
  isSandboxProtectedBackendPath,
  parseReadyPortLine,
  shouldProxyToBackend,
} from '../../src-electron/backend.ts';

describe('Homebox Electron companion backend helpers', () => {
  it('builds isolated local-only SQLite env with ephemeral loopback port and telemetry/OIDC disabled', () => {
    const env = buildHomeboxBackendEnv({
      dataDir: 'C:\\Users\\demo\\homebox-data',
      apiKeyPepper: 'a'.repeat(96),
      hostKey: 'b'.repeat(64),
      baseEnv: {},
    });

    expect(env.HBOX_MODE).toBe('production');
    expect(env.HBOX_WEB_HOST).toBe('127.0.0.1');
    expect(env.HBOX_WEB_PORT).toBe('0');
    expect(env.HBOX_DATABASE_DRIVER).toBe('sqlite3');
    expect(env.HBOX_DATABASE_SQLITE_PATH).toContain('C:/Users/demo/homebox-data/homebox.db?');
    expect(env.HBOX_STORAGE_CONN_STRING).toBe('file:///./');
    expect(env.HBOX_STORAGE_PREFIX_PATH).toBe('storage');
    expect(env.HBOX_OPTIONS_ALLOW_REGISTRATION).toBe('false');
    expect(env.HBOX_OPTIONS_ALLOW_ANALYTICS).toBe('false');
    expect(env.HBOX_OPTIONS_GITHUB_RELEASE_CHECK).toBe('false');
    expect(env.HBOX_OIDC_ENABLED).toBe('false');
    expect(env.HBOX_OTEL_ENABLED).toBe('false');
    expect(env.HBOX_AUTH_RATE_LIMIT_ENABLED).toBe('false');
    expect(env.HOMEBOX_NIMI_HOST_KEY).toBe('b'.repeat(64));
    expect(env.HOMEBOX_NIMI_READY_STDOUT).toBe('1');
  });

  it('parses valid ready port lines and ignores non-ready log lines', () => {
    expect(parseReadyPortLine(`${NIMI_READY_PREFIX}{"ready":45123}`)).toBe(45123);
    expect(parseReadyPortLine('INF Server is running on 127.0.0.1:45123')).toBeNull();
    expect(parseReadyPortLine(`${NIMI_READY_PREFIX}{"ready":0}`)).toBeNull();
    expect(parseReadyPortLine(`${NIMI_READY_PREFIX}{"ready":70000}`)).toBeNull();
    expect(parseReadyPortLine(`${NIMI_READY_PREFIX}{not-json}`)).toBeNull();
  });

  it('routes only explicit /api paths to the Go companion and sandboxes API responses', () => {
    expect(shouldProxyToBackend('/api/v1/entities')).toBe(true);
    expect(shouldProxyToBackend('/api/v1/nimi/local-session')).toBe(true);
    expect(shouldProxyToBackend('/api')).toBe(true);
    expect(shouldProxyToBackend('/home')).toBe(false);
    expect(shouldProxyToBackend('/_nuxt/app.js')).toBe(false);
    expect(shouldProxyToBackend('/set-theme.js')).toBe(false);

    expect(isSandboxProtectedBackendPath('/api/v1/entities')).toBe(true);
    expect(isSandboxProtectedBackendPath('/index.html')).toBe(false);
  });

  it('spawns compiled Go companion, enforces host key, auto-provisions household, and persists items in SQLite', async () => {
    const repoRoot = process.cwd();
    const exeName = process.platform === 'win32' ? 'homebox.exe' : 'homebox';
    const binaryPath = path.join(repoRoot, '.nimi', 'local', 'backend', exeName);
    if (!existsSync(binaryPath)) {
      throw new Error(`Expected compiled Go companion binary at ${binaryPath}`);
    }

    const tempProfile = mkdtempSync(path.join(os.tmpdir(), 'homebox-vitest-'));
    const backend = new HomeboxBackend(repoRoot, tempProfile, false);
    try {
      const port = await backend.waitForPort();
      expect(port).toBeGreaterThan(0);

      // Direct unauthenticated localhost access without X-Nimi-Host-Key must fail closed (403).
      const directRes = await fetch(`http://127.0.0.1:${port}/api/v1/nimi/local-session`, { method: 'POST' });
      expect(directRes.status).toBe(403);

      // Proxied local session idempotently provisions local household, starter locations, tags, and entity types.
      const sessionRes = await backend.proxyRequest(
        '/api/v1/nimi/local-session',
        '',
        new Request('http://127.0.0.1:4429/api/v1/nimi/local-session', { method: 'POST' }),
      );
      expect(sessionRes.status).toBe(200);
      const sessionPayload = (await sessionRes.json()) as {
        token: string;
        attachmentToken: string;
        expiresAt: string;
      };
      expect(sessionPayload.token.startsWith('Bearer ')).toBe(true);
      expect(sessionPayload.attachmentToken.length).toBeGreaterThan(10);

      const authHeaders = {
        authorization: sessionPayload.token,
        'content-type': 'application/json',
      };

      // Verify entity types (Item + Location), starter locations, and starter tags exist.
      const typesRes = await backend.proxyRequest(
        '/api/v1/entity-types',
        '',
        new Request('http://127.0.0.1:4429/api/v1/entity-types', { headers: authHeaders }),
      );
      expect(typesRes.status).toBe(200);
      const entityTypes = (await typesRes.json()) as Array<{ id: string; name: string; isLocation: boolean }>;
      const itemType = entityTypes.find((t) => !t.isLocation);
      const locationType = entityTypes.find((t) => t.isLocation);
      expect(itemType?.id).toBeTruthy();
      expect(locationType?.id).toBeTruthy();

      const tagsRes = await backend.proxyRequest(
        '/api/v1/tags',
        '',
        new Request('http://127.0.0.1:4429/api/v1/tags', { headers: authHeaders }),
      );
      expect(tagsRes.status).toBe(200);
      const tags = (await tagsRes.json()) as Array<{ id: string; name: string }>;
      const electronicsTag = tags.find((t) => t.name === 'Electronics');
      expect(electronicsTag?.id).toBeTruthy();

      // Create a custom location ("Study Desk Drawer") like the AI Home Cataloger flow.
      const locRes = await backend.proxyRequest(
        '/api/v1/entities',
        '',
        new Request('http://127.0.0.1:4429/api/v1/entities', {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({
            name: 'Study Desk Drawer',
            description: 'Desk storage',
            parentId: null,
            entityTypeId: locationType!.id,
            quantity: 1,
            tagIds: [],
          }),
        }),
      );
      expect(locRes.status).toBe(201);
      const createdLocation = (await locRes.json()) as { id: string; name: string };
      expect(createdLocation.name).toBe('Study Desk Drawer');

      // Create an item and update its purchase + warranty + serial fields into SQLite.
      const createItemRes = await backend.proxyRequest(
        '/api/v1/entities',
        '',
        new Request('http://127.0.0.1:4429/api/v1/entities', {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({
            name: 'Sony WH-1000XM5 Headphones',
            description: 'Wireless noise-canceling headphones',
            parentId: createdLocation.id,
            entityTypeId: itemType!.id,
            quantity: 1,
            manufacturer: 'Sony',
            modelNumber: 'WH-1000XM5',
            tagIds: [electronicsTag!.id],
          }),
        }),
      );
      expect(createItemRes.status).toBe(201);
      const createdItem = (await createItemRes.json()) as Record<string, unknown> & { id: string };

      const updateItemRes = await backend.proxyRequest(
        `/api/v1/entities/${createdItem.id}`,
        '',
        new Request(`http://127.0.0.1:4429/api/v1/entities/${createdItem.id}`, {
          method: 'PUT',
          headers: authHeaders,
          body: JSON.stringify({
            ...createdItem,
            parentId: createdLocation.id,
            locationId: null,
            entityTypeId: itemType!.id,
            tagIds: [electronicsTag!.id],
            purchasePrice: 349,
            purchaseDate: '2026-03-10',
            purchaseFrom: 'Best Buy',
            warrantyExpires: '2028-03-10',
            warrantyDetails: '2-year warranty',
            serialNumber: 'SN-XM5-2026',
            insured: true,
          }),
        }),
      );
      expect(updateItemRes.status).toBe(200);
      const updatedItem = (await updateItemRes.json()) as {
        id: string;
        name: string;
        purchasePrice: number;
        purchaseFrom: string;
        warrantyDetails: string;
        serialNumber: string;
        insured: boolean;
      };
      expect(updatedItem.purchasePrice).toBe(349);
      expect(updatedItem.purchaseFrom).toBe('Best Buy');
      expect(updatedItem.warrantyDetails).toBe('2-year warranty');
      expect(updatedItem.serialNumber).toBe('SN-XM5-2026');
      expect(updatedItem.insured).toBe(true);

      // Verify dashboard statistics reflect the persisted SQLite item.
      const statsRes = await backend.proxyRequest(
        '/api/v1/groups/statistics',
        '',
        new Request('http://127.0.0.1:4429/api/v1/groups/statistics', { headers: authHeaders }),
      );
      expect(statsRes.status).toBe(200);
      const stats = (await statsRes.json()) as { totalItems: number; totalItemPrice: number };
      expect(stats.totalItems).toBe(1);
      expect(stats.totalItemPrice).toBe(349);

      // Verify SQLite file exists exclusively inside the temp Nimi profile directory.
      expect(existsSync(path.join(tempProfile, 'homebox-data', 'homebox.db'))).toBe(true);
    } finally {
      backend.stop();
      await new Promise((resolve) => setTimeout(resolve, 400));
      rmSync(tempProfile, { recursive: true, force: true });
    }
  }, 30_000);
});
