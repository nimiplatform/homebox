import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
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
import {
  commitReviewedInventoryDraft,
  stageDraftAttachment,
  type InventoryCommitGateway,
  type InventoryItemContext,
  type InventoryLocationContext,
} from '../../frontend/nimi/cataloger.ts';

// Minimal valid 1x1 PNG bytes for real attachment upload verification.
const MINIMAL_PNG_BYTES = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
  0x89, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x44, 0x41,
  0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
  0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00,
  0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
  0x42, 0x60, 0x82,
]);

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

  it('enforces OCR confirm-before-save, deduplicates item/location/attachment, and preserves item + location + label/tag correspondence across backend reopen', async () => {
    const repoRoot = process.cwd();
    const exeName = process.platform === 'win32' ? 'homebox.exe' : 'homebox';
    const binaryPath = path.join(repoRoot, '.nimi', 'local', 'backend', exeName);
    if (!existsSync(binaryPath)) {
      throw new Error(`Expected compiled Go companion binary at ${binaryPath}`);
    }

    const tempProfile = mkdtempSync(path.join(os.tmpdir(), 'homebox-reopen-'));

    async function createLiveGateway(
      backend: HomeboxBackend,
      authHeaders: Record<string, string>,
      itemTypeId: string,
      locationTypeId: string,
    ): Promise<InventoryCommitGateway> {
      return {
        listLocations: async (): Promise<InventoryLocationContext[]> => {
          const res = await backend.proxyRequest(
            '/api/v1/entities',
            '?isLocation=true&pageSize=100',
            new Request('http://127.0.0.1:4429/api/v1/entities?isLocation=true&pageSize=100', { headers: authHeaders }),
          );
          expect(res.status).toBe(200);
          const body = (await res.json()) as { items?: Array<{ id: string; name: string }> };
          return (body.items ?? []).map((loc) => ({ id: loc.id, name: loc.name }));
        },
        listExistingItems: async (): Promise<InventoryItemContext[]> => {
          const res = await backend.proxyRequest(
            '/api/v1/entities',
            '?pageSize=100',
            new Request('http://127.0.0.1:4429/api/v1/entities?pageSize=100', { headers: authHeaders }),
          );
          expect(res.status).toBe(200);
          const body = (await res.json()) as {
            items?: Array<{ id: string; name: string; location?: { name?: string }; parent?: { name?: string }; tags?: Array<{ name: string }> }>;
          };
          const detailed: InventoryItemContext[] = [];
          for (const summary of body.items ?? []) {
            const detailRes = await backend.proxyRequest(
              `/api/v1/entities/${summary.id}`,
              '',
              new Request(`http://127.0.0.1:4429/api/v1/entities/${summary.id}`, { headers: authHeaders }),
            );
            const detail = (await detailRes.json()) as {
              id: string;
              name: string;
              quantity?: number;
              purchasePrice?: number;
              insured?: boolean;
              modelNumber?: string;
              serialNumber?: string;
              manufacturer?: string;
              location?: { name?: string };
              parent?: { name?: string };
              tags?: Array<{ name: string }>;
            };
            detailed.push({
              id: detail.id,
              name: detail.name,
              locationName: detail.location?.name || detail.parent?.name || summary.location?.name || summary.parent?.name || '',
              quantity: detail.quantity ?? 1,
              purchasePrice: detail.purchasePrice ?? 0,
              insured: detail.insured ?? false,
              tags: (detail.tags ?? summary.tags ?? []).map((t) => t.name),
              modelNumber: detail.modelNumber ?? '',
              serialNumber: detail.serialNumber ?? '',
              manufacturer: detail.manufacturer ?? '',
            });
          }
          return detailed;
        },
        createLocation: async (name: string) => {
          const res = await backend.proxyRequest(
            '/api/v1/entities',
            '',
            new Request('http://127.0.0.1:4429/api/v1/entities', {
              method: 'POST',
              headers: authHeaders,
              body: JSON.stringify({
                name,
                description: '',
                parentId: null,
                entityTypeId: locationTypeId,
                quantity: 1,
                tagIds: [],
              }),
            }),
          );
          expect(res.status).toBe(201);
          return (await res.json()) as { id: string; name: string };
        },
        createItem: async (payload) => {
          const res = await backend.proxyRequest(
            '/api/v1/entities',
            '',
            new Request('http://127.0.0.1:4429/api/v1/entities', {
              method: 'POST',
              headers: authHeaders,
              body: JSON.stringify({
                ...payload,
                entityTypeId: itemTypeId,
              }),
            }),
          );
          expect(res.status).toBe(201);
          const raw = (await res.json()) as Record<string, unknown> & { id: string };
          return { id: raw.id, raw: { ...raw, entityTypeId: itemTypeId } };
        },
        getItem: async (id: string) => {
          const res = await backend.proxyRequest(
            `/api/v1/entities/${id}`,
            '',
            new Request(`http://127.0.0.1:4429/api/v1/entities/${id}`, { headers: authHeaders }),
          );
          expect(res.status).toBe(200);
          const raw = (await res.json()) as Record<string, unknown> & {
            id: string;
            attachments?: Array<{ title?: string }>;
          };
          return {
            id: raw.id,
            raw: { ...raw, entityTypeId: itemTypeId },
            existingAttachmentTitles: (raw.attachments ?? [])
              .map((att) => att.title)
              .filter((t): t is string => typeof t === 'string' && t.length > 0),
          };
        },
        updateItem: async (id: string, payload: Record<string, unknown>) => {
          const res = await backend.proxyRequest(
            `/api/v1/entities/${id}`,
            '',
            new Request(`http://127.0.0.1:4429/api/v1/entities/${id}`, {
              method: 'PUT',
              headers: authHeaders,
              body: JSON.stringify(payload),
            }),
          );
          expect(res.status).toBe(200);
        },
        addAttachment: async (itemId, attachment) => {
          const formData = new FormData();
          const bytes = attachment.bytes ?? MINIMAL_PNG_BYTES;
          formData.append('file', new Blob([new Uint8Array(bytes)], { type: attachment.mimeType }), attachment.filename);
          formData.append('type', attachment.attachmentType);
          formData.append('name', attachment.filename);
          formData.append('primary', 'false');
          const res = await backend.proxyRequest(
            `/api/v1/entities/${itemId}/attachments`,
            '',
            new Request(`http://127.0.0.1:4429/api/v1/entities/${itemId}/attachments`, {
              method: 'POST',
              headers: { authorization: authHeaders.authorization! },
              body: formData,
            }),
          );
          expect(res.status).toBe(201);
        },
      };
    }

    let firstBackend: HomeboxBackend | undefined = new HomeboxBackend(repoRoot, tempProfile, false);
    let reopenedBackend: HomeboxBackend | undefined;
    let savedItemId = '';
    let savedLocationId = '';
    let electronicsTagId = '';

    try {
      await firstBackend.waitForPort();

      const sessionRes = await firstBackend.proxyRequest(
        '/api/v1/nimi/local-session',
        '',
        new Request('http://127.0.0.1:4429/api/v1/nimi/local-session', { method: 'POST' }),
      );
      expect(sessionRes.status).toBe(200);
      const sessionPayload = (await sessionRes.json()) as { token: string; attachmentToken: string };
      const authHeaders = { authorization: sessionPayload.token, 'content-type': 'application/json' };

      const typesRes = await firstBackend.proxyRequest(
        '/api/v1/entity-types',
        '',
        new Request('http://127.0.0.1:4429/api/v1/entity-types', { headers: authHeaders }),
      );
      const entityTypes = (await typesRes.json()) as Array<{ id: string; isLocation: boolean }>;
      const itemTypeId = entityTypes.find((t) => !t.isLocation)!.id;
      const locationTypeId = entityTypes.find((t) => t.isLocation)!.id;

      const tagsRes = await firstBackend.proxyRequest(
        '/api/v1/tags',
        '',
        new Request('http://127.0.0.1:4429/api/v1/tags', { headers: authHeaders }),
      );
      const tags = (await tagsRes.json()) as Array<{ id: string; name: string }>;
      electronicsTagId = tags.find((t) => t.name === 'Electronics')!.id;

      const gateway = await createLiveGateway(firstBackend, authHeaders, itemTypeId, locationTypeId);
      const stagedReceipt = stageDraftAttachment([], {
        filename: 'receipt-bestbuy.png',
        mimeType: 'image/png',
        bytes: MINIMAL_PNG_BYTES,
        attachmentType: 'receipt',
        includeOnSave: true,
      });

      const baseDraft = {
        name: 'Sony WH-1000XM5 Headphones',
        description: 'OCR scanned headphones receipt',
        quantity: 1,
        locationId: '',
        suggestedNewLocationName: 'Study Desk Drawer',
        createNewLocation: true,
        manufacturer: 'Sony',
        modelNumber: 'WH-1000XM5',
        serialNumber: 'SN-XM5-2026',
        purchasePrice: 349,
        purchaseDate: '2026-03-10',
        purchaseFrom: 'Best Buy',
        warrantyExpires: '2028-03-10',
        warrantyDetails: '2-year warranty',
        lifetimeWarranty: false,
        insured: true,
        notes: 'Reviewed OCR draft',
        tagIds: [electronicsTagId],
        attachments: stagedReceipt.attachments,
        requiresOcrConfirmation: true,
      };

      // 1. Unconfirmed OCR draft MUST fail closed with zero SQLite writes.
      const unconfirmed = await commitReviewedInventoryDraft(
        { ...baseDraft, ocrConfirmedByUser: false },
        gateway,
      );
      expect(unconfirmed.status).toBe('confirmation-required');
      const statsBefore = (await (await firstBackend.proxyRequest(
        '/api/v1/groups/statistics',
        '',
        new Request('http://127.0.0.1:4429/api/v1/groups/statistics', { headers: authHeaders }),
      )).json()) as { totalItems: number };
      expect(statsBefore.totalItems).toBe(0);

      // 2. Confirmed OCR draft writes item + bound location + Electronics tag + receipt PNG attachment.
      const confirmed = await commitReviewedInventoryDraft(
        { ...baseDraft, ocrConfirmedByUser: true },
        gateway,
      );
      expect(confirmed.status).toBe('saved');
      if (confirmed.status !== 'saved') throw new Error('Expected saved result');
      expect(confirmed.action).toBe('created');
      expect(confirmed.locationCreated).toBe(true);
      expect(confirmed.uploadedAttachmentCount).toBe(1);
      savedItemId = confirmed.itemId;
      savedLocationId = confirmed.locationId;

      // 3. Re-submitting same OCR draft detects duplicate & deduplicates location + item + attachment.
      const duplicatePrompt = await commitReviewedInventoryDraft(
        { ...baseDraft, ocrConfirmedByUser: true },
        gateway,
      );
      expect(duplicatePrompt.status).toBe('duplicate-resolution-required');

      const deduplicated = await commitReviewedInventoryDraft(
        { ...baseDraft, ocrConfirmedByUser: true, duplicateResolution: 'update-existing' },
        gateway,
      );
      expect(deduplicated).toEqual({
        status: 'saved',
        action: 'updated-existing',
        itemId: savedItemId,
        locationId: savedLocationId,
        locationCreated: false,
        locationDeduplicated: true,
        uploadedAttachmentCount: 0,
        skippedDuplicateAttachmentCount: 1,
      });

      // 4. STOP the first backend completely and REOPEN a brand new Go backend on the same SQLite profile!
      firstBackend.stop();
      firstBackend = undefined;
      await new Promise((resolve) => setTimeout(resolve, 400));

      reopenedBackend = new HomeboxBackend(repoRoot, tempProfile, false);
      const reopenedPort = await reopenedBackend.waitForPort();
      expect(reopenedPort).toBeGreaterThan(0);

      const reopenSessionRes = await reopenedBackend.proxyRequest(
        '/api/v1/nimi/local-session',
        '',
        new Request('http://127.0.0.1:4429/api/v1/nimi/local-session', { method: 'POST' }),
      );
      expect(reopenSessionRes.status).toBe(200);
      const reopenSession = (await reopenSessionRes.json()) as { token: string; attachmentToken: string };
      const reopenHeaders = { authorization: reopenSession.token, 'content-type': 'application/json' };

      // 5. Find original item by TAG across reopen!
      const byTagRes = await reopenedBackend.proxyRequest(
        '/api/v1/entities',
        `?tags=${encodeURIComponent(electronicsTagId)}`,
        new Request(`http://127.0.0.1:4429/api/v1/entities?tags=${encodeURIComponent(electronicsTagId)}`, {
          headers: reopenHeaders,
        }),
      );
      expect(byTagRes.status).toBe(200);
      const byTagBody = (await byTagRes.json()) as {
        total: number;
        items: Array<{ id: string; name: string; assetId: string; location?: { id: string; name: string }; tags?: Array<{ id: string; name: string }> }>;
      };
      expect(byTagBody.total).toBe(1);
      expect(byTagBody.items).toHaveLength(1);
      const foundItem = byTagBody.items[0]!;
      expect(foundItem.id).toBe(savedItemId);
      expect(foundItem.name).toBe('Sony WH-1000XM5 Headphones');
      expect(foundItem.tags?.some((t) => t.id === electronicsTagId && t.name === 'Electronics')).toBe(true);

      // 6. Verify bound location & full location path persist across reopen!
      const pathRes = await reopenedBackend.proxyRequest(
        `/api/v1/entities/${savedItemId}/path`,
        '',
        new Request(`http://127.0.0.1:4429/api/v1/entities/${savedItemId}/path`, { headers: reopenHeaders }),
      );
      expect(pathRes.status).toBe(200);
      const fullPath = (await pathRes.json()) as Array<{ id: string; name: string; type: string }>;
      expect(fullPath.some((entry) => entry.id === savedLocationId && entry.name === 'Study Desk Drawer')).toBe(true);

      // 7. Verify detail fields, persisted single attachment, and attachment binary download across reopen!
      const detailRes = await reopenedBackend.proxyRequest(
        `/api/v1/entities/${savedItemId}`,
        '',
        new Request(`http://127.0.0.1:4429/api/v1/entities/${savedItemId}`, { headers: reopenHeaders }),
      );
      expect(detailRes.status).toBe(200);
      const detail = (await detailRes.json()) as {
        id: string;
        assetId: string;
        modelNumber: string;
        serialNumber: string;
        attachments: Array<{ id: string; title: string; type: string }>;
      };
      expect(detail.modelNumber).toBe('WH-1000XM5');
      expect(detail.serialNumber).toBe('SN-XM5-2026');
      expect(detail.attachments).toHaveLength(1);
      expect(detail.attachments[0]?.title).toBe('receipt-bestbuy.png');
      expect(detail.attachments[0]?.type).toBe('receipt');

      const attDownloadRes = await reopenedBackend.proxyRequest(
        `/api/v1/entities/${savedItemId}/attachments/${detail.attachments[0]!.id}`,
        '',
        new Request(
          `http://127.0.0.1:4429/api/v1/entities/${savedItemId}/attachments/${detail.attachments[0]!.id}`,
          { headers: { authorization: reopenSession.token } },
        ),
      );
      expect(attDownloadRes.status).toBe(200);
      const downloadedBytes = new Uint8Array(await attDownloadRes.arrayBuffer());
      expect(downloadedBytes.byteLength).toBeGreaterThan(0);

      // 8. Verify label / asset ID correspondence across reopen!
      if (detail.assetId) {
        const assetRes = await reopenedBackend.proxyRequest(
          `/api/v1/assets/${encodeURIComponent(detail.assetId)}`,
          '',
          new Request(`http://127.0.0.1:4429/api/v1/assets/${encodeURIComponent(detail.assetId)}`, {
            headers: reopenHeaders,
          }),
        );
        expect(assetRes.status).toBe(200);
        const assetLookup = (await assetRes.json()) as { items?: Array<{ id: string }> };
        expect(assetLookup.items?.some((it) => it.id === savedItemId)).toBe(true);
      }

      const labelRes = await reopenedBackend.proxyRequest(
        `/api/v1/labelmaker/entity/${savedItemId}`,
        '',
        new Request(`http://127.0.0.1:4429/api/v1/labelmaker/entity/${savedItemId}`, {
          headers: reopenHeaders,
        }),
      );
      expect(labelRes.status).toBe(200);
      const labelBytes = new Uint8Array(await labelRes.arrayBuffer());
      expect(labelBytes.byteLength).toBeGreaterThan(0);

      // 9. Verify no orphaned .tmp pepper files remain in the profile directory.
      const dataEntries = readdirSync(path.join(tempProfile, 'homebox-data'));
      expect(dataEntries).toContain('api-key.pepper');
      expect(dataEntries.some((entry) => entry.endsWith('.tmp'))).toBe(false);
    } finally {
      firstBackend?.stop();
      reopenedBackend?.stop();
      await new Promise((resolve) => setTimeout(resolve, 400));
      rmSync(tempProfile, { recursive: true, force: true });
    }
  }, 45_000);
});
