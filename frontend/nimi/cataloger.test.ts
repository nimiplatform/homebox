import { describe, expect, it, vi } from 'vitest';
import { NIMI_CONNECTION_REQUIRED_REASON_CODE } from '@nimiplatform/app-shell';
import {
  CATALOGER_SLOT_ID,
  OCR_SLOT_ID,
  addYearsToIsoDate,
  buildCatalogParseMessages,
  buildInventoryAuditMessages,
  formatDocumentOcrText,
  parseItemDraftFromOutput,
  runHomeboxCatalogerStream,
  runReceiptOrLabelOcr,
  type InventoryContextSnapshot,
} from './cataloger.ts';
import {
  HOMEBOX_LOCAL_ATTACHMENT_TOKEN_KEY,
  HOMEBOX_LOCAL_TOKEN_KEY,
  clearStoredLocalSession,
  ensureLocalHomeboxSession,
} from './local-session.ts';

const SAMPLE_INVENTORY: InventoryContextSnapshot = {
  currencyCode: 'USD',
  todayIso: '2026-12-18',
  totalItems: 2,
  totalValue: 998,
  locations: [
    { id: 'loc-office', name: 'Office', itemCount: 1 },
    { id: 'loc-garage', name: 'Garage', itemCount: 1 },
    { id: 'loc-living', name: 'Living Room', itemCount: 0 },
  ],
  tags: [
    { id: 'tag-electronics', name: 'Electronics' },
    { id: 'tag-appliances', name: 'Appliances' },
    { id: 'tag-important', name: 'Important' },
  ],
  items: [
    {
      id: 'item-1',
      name: 'Sony WH-1000XM5 Headphones',
      locationName: 'Office',
      quantity: 1,
      purchasePrice: 349,
      insured: true,
      tags: ['Electronics'],
      manufacturer: 'Sony',
      modelNumber: 'WH-1000XM5',
      serialNumber: 'SN-XM5-001',
      purchaseDate: '2026-03-10',
      purchaseFrom: 'Best Buy',
      warrantyExpires: '2028-03-10',
      lifetimeWarranty: false,
    },
    {
      id: 'item-2',
      name: 'Dyson V15 Detect',
      locationName: 'Garage',
      quantity: 1,
      purchasePrice: 649,
      insured: false,
      tags: ['Appliances'],
      manufacturer: 'Dyson',
      modelNumber: 'V15',
      serialNumber: '',
      purchaseDate: '2025-11-22',
      purchaseFrom: 'Costco',
      warrantyExpires: '2027-11-22',
      lifetimeWarranty: false,
    },
  ],
};

describe('Homebox AI Cataloger prompt grounding and structured parser', () => {
  it('grounds catalog prompts with real locations, tags, currency, and today date', () => {
    const prompt = 'Sony WH-1000XM5 headphones bought 2026-03-10 for $349 at Best Buy, 2-year warranty, stored in Study Desk Drawer';
    const messages = buildCatalogParseMessages(prompt, SAMPLE_INVENTORY);
    expect(messages).toHaveLength(2);
    expect(messages[0]?.role).toBe('system');
    expect(messages[0]?.text).toContain('Office (id=loc-office)');
    expect(messages[0]?.text).toContain('Electronics (id=tag-electronics)');
    expect(messages[0]?.text).toContain('2026-12-18');
    expect(messages[0]?.text).toContain('USD');
    expect(messages[1]).toEqual({ role: 'user', text: prompt });
  });

  it('grounds inventory audit prompts with computed insured value and documentation gaps', () => {
    const messages = buildInventoryAuditMessages('Check insurance coverage', SAMPLE_INVENTORY);
    expect(messages[0]?.text).toContain('2 total items, total recorded value 998.00 USD');
    expect(messages[0]?.text).toContain('1 insured (349.00 USD), uninsured value 649.00 USD');
    expect(messages[0]?.text).toContain('1 missing serial number');
    expect(messages[0]?.text).toContain('Sony WH-1000XM5 Headphones');
    expect(messages[0]?.text).toContain('warrantyUntil=2028-03-10');
    expect(messages[1]?.text).toBe('Check insurance coverage');
  });

  it('parses fenced JSON draft, computes warranty date, matches tags, and preserves new location', () => {
    const llmOutput = [
      'Drafted Sony WH-1000XM5 headphones with 2-year warranty in Study Desk Drawer.',
      '```json',
      JSON.stringify({
        name: 'Sony WH-1000XM5 Headphones',
        description: 'Wireless noise-canceling headphones',
        quantity: 1,
        locationName: 'Study Desk Drawer',
        locationId: '',
        manufacturer: 'Sony',
        modelNumber: 'WH-1000XM5',
        serialNumber: 'SN-12345',
        purchasePrice: 349,
        purchaseDate: '2026-03-10',
        purchaseFrom: 'Best Buy',
        warrantyExpires: '',
        warrantyDetails: '2-year warranty',
        lifetimeWarranty: false,
        insured: false,
        notes: 'Bought on sale',
        tagNames: ['Electronics'],
        tagIds: ['tag-electronics'],
      }),
      '```',
    ].join('\n');

    const draft = parseItemDraftFromOutput(
      llmOutput,
      SAMPLE_INVENTORY,
      'Sony WH-1000XM5 headphones bought 2026-03-10 for $349 at Best Buy, 2-year warranty, stored in Study Desk Drawer',
    );

    expect(draft).not.toBeNull();
    expect(draft?.name).toBe('Sony WH-1000XM5 Headphones');
    expect(draft?.locationName).toBe('Study Desk Drawer');
    expect(draft?.locationId).toBe('');
    expect(draft?.createNewLocation).toBe(true);
    expect(draft?.purchasePrice).toBe(349);
    expect(draft?.purchaseDate).toBe('2026-03-10');
    expect(draft?.warrantyExpires).toBe('2028-03-10');
    expect(draft?.purchaseFrom).toBe('Best Buy');
    expect(draft?.manufacturer).toBe('Sony');
    expect(draft?.modelNumber).toBe('WH-1000XM5');
    expect(draft?.serialNumber).toBe('SN-12345');
    expect(draft?.tagIds).toEqual(['tag-electronics']);
  });

  it('matches existing locations case-insensitively and falls back when model omits JSON', () => {
    const draft = parseItemDraftFromOutput(
      'I prepared a draft for your vacuum cleaner.',
      SAMPLE_INVENTORY,
      'Dyson V15 vacuum bought 2025-11-22 for $649 at Costco, 2-year warranty, insured, stored in Garage',
    );

    expect(draft).not.toBeNull();
    expect(draft?.locationId).toBe('loc-garage');
    expect(draft?.createNewLocation).toBe(false);
    expect(draft?.purchasePrice).toBe(649);
    expect(draft?.purchaseDate).toBe('2025-11-22');
    expect(draft?.warrantyExpires).toBe('2027-11-22');
    expect(draft?.insured).toBe(true);
    expect(draft?.tagIds).toContain('tag-appliances');
    expect(addYearsToIsoDate('2026-03-10', 2)).toBe('2028-03-10');
  });
});

describe('Homebox AI Cataloger runtime guard, streaming, and cancellation', () => {
  it('returns connection-required quietly without error when runtime is disconnected', async () => {
    const requireRuntime = vi.fn().mockResolvedValue({
      ok: false,
      reason: 'disconnected',
      reasonCode: NIMI_CONNECTION_REQUIRED_REASON_CODE,
      prompted: true,
      slotId: CATALOGER_SLOT_ID,
    });

    const result = await runHomeboxCatalogerStream({
      mode: 'catalog',
      promptText: 'Sony headphones $349',
      inventoryContext: SAMPLE_INVENTORY,
      requireRuntime,
    });

    expect(requireRuntime).toHaveBeenCalledWith({
      feature: 'AI Home Cataloger & Warranty Assistant',
      action: 'ai',
      slotId: CATALOGER_SLOT_ID,
    });
    expect(result.status).toBe('connection-required');
  });

  it('streams deltas and extracts structured Homebox item draft on completion', async () => {
    const deltas: string[] = [];
    const cancelMock = vi.fn();
    const streamTurnMock = vi.fn().mockResolvedValue({
      cancel: cancelMock,
      async *[Symbol.asyncIterator]() {
        yield { type: 'delta', sequence: '1', traceId: 't1', itemIndex: 0, text: 'Cataloged item.\n```json\n' };
        yield {
          type: 'delta',
          sequence: '2',
          traceId: 't1',
          itemIndex: 0,
          text: '{"name":"Sony WH-1000XM5","purchasePrice":349,"purchaseDate":"2026-03-10","warrantyExpires":"2028-03-10","locationName":"Office","tagNames":["Electronics"]}\n```',
        };
        yield { type: 'completed', sequence: '3', traceId: 't1', finishReason: 'stop' };
      },
    });

    const requireRuntime = vi.fn().mockResolvedValue({
      ok: true,
      scope: {
        signal: new AbortController().signal,
        client: { ai: { text: { streamTurn: streamTurnMock } } },
      },
    });

    const result = await runHomeboxCatalogerStream({
      mode: 'catalog',
      promptText: 'Sony WH-1000XM5 $349',
      inventoryContext: SAMPLE_INVENTORY,
      onDelta: (text) => deltas.push(text),
      requireRuntime,
    });

    expect(streamTurnMock).toHaveBeenCalledWith(
      expect.objectContaining({ selection: { slotId: CATALOGER_SLOT_ID } }),
    );
    expect(deltas).toHaveLength(2);
    expect(result.status).toBe('completed');
    if (result.status === 'completed') {
      expect(result.draft?.name).toBe('Sony WH-1000XM5');
      expect(result.draft?.locationId).toBe('loc-office');
      expect(result.draft?.purchasePrice).toBe(349);
      expect(result.draft?.warrantyExpires).toBe('2028-03-10');
    }
    expect(cancelMock).not.toHaveBeenCalled();
  });

  it('cancels active stream immediately on caller abort or transient scope disconnect', async () => {
    const cancelMock = vi.fn();
    const scopeController = new AbortController();
    const streamTurnMock = vi.fn().mockResolvedValue({
      cancel: cancelMock,
      async *[Symbol.asyncIterator]() {
        yield { type: 'delta', sequence: '1', traceId: 't2', itemIndex: 0, text: 'Auditing...' };
        scopeController.abort();
        yield { type: 'delta', sequence: '2', traceId: 't2', itemIndex: 0, text: 'Should not process' };
      },
    });

    const requireRuntime = vi.fn().mockResolvedValue({
      ok: true,
      scope: {
        signal: scopeController.signal,
        client: { ai: { text: { streamTurn: streamTurnMock } } },
      },
    });

    const result = await runHomeboxCatalogerStream({
      mode: 'audit',
      promptText: 'Summarize insurance',
      inventoryContext: SAMPLE_INVENTORY,
      requireRuntime,
    });

    expect(cancelMock).toHaveBeenCalledTimes(1);
    expect(result.status).toBe('canceled');
    if (result.status === 'canceled') {
      expect(result.text).toBe('Auditing...');
    }
  });
});

describe('Homebox Receipt & Serial Label OCR integration', () => {
  it('reconstructs ordered text lines from DocumentOcr words', () => {
    const text = formatDocumentOcrText({
      imageArtifactId: 'art-1',
      width: 800,
      height: 1200,
      words: [
        { text: '349.00', blockIndex: 1, lineIndex: 1, box: { x1: 200, y1: 100, x2: 260, y2: 120 } },
        { text: 'TOTAL', blockIndex: 1, lineIndex: 1, box: { x1: 20, y1: 100, x2: 90, y2: 120 } },
        { text: 'BUY', blockIndex: 0, lineIndex: 0, box: { x1: 100, y1: 10, x2: 160, y2: 30 } },
        { text: 'BEST', blockIndex: 0, lineIndex: 0, box: { x1: 10, y1: 10, x2: 80, y2: 30 } },
      ],
    });
    expect(text).toBe('BEST BUY\nTOTAL 349.00');
  });

  it('uploads image artifact, runs document-ocr job on ocr slot, and returns extracted text', async () => {
    const uploadStream = vi.fn().mockResolvedValue({ artifactId: 'art-label-1', sizeBytes: 4, mimeType: 'image/png' });
    const submit = vi.fn().mockResolvedValue({ job: { jobId: 'job-ocr-1', status: 'submitted' } });
    const subscribe = vi.fn().mockResolvedValue({
      cancel: vi.fn(),
      async *[Symbol.asyncIterator]() {
        yield { eventType: 'running', sequence: '1', traceId: 't3', timestamp: null };
        yield { eventType: 'completed', sequence: '2', traceId: 't3', timestamp: null };
      },
    });
    const get = vi.fn().mockResolvedValue({
      job: { jobId: 'job-ocr-1', status: 'completed' },
      documentOcr: {
        imageArtifactId: 'art-label-1',
        width: 400,
        height: 600,
        words: [
          { text: 'SONY', blockIndex: 0, lineIndex: 0, box: { x1: 10, y1: 10, x2: 60, y2: 30 } },
          { text: 'WH-1000XM5', blockIndex: 0, lineIndex: 0, box: { x1: 70, y1: 10, x2: 180, y2: 30 } },
          { text: 'S/N:99218', blockIndex: 0, lineIndex: 1, box: { x1: 10, y1: 50, x2: 120, y2: 70 } },
        ],
      },
    });

    const requireRuntime = vi.fn().mockResolvedValue({
      ok: true,
      scope: {
        signal: new AbortController().signal,
        client: {
          ai: {
            artifacts: { uploadStream },
            scenarioJobs: { submit, subscribe, get, cancel: vi.fn() },
          },
        },
      },
    });

    const result = await runReceiptOrLabelOcr({
      fileBytes: new Uint8Array([137, 80, 78, 71]),
      mimeType: 'image/png',
      requireRuntime,
    });

    expect(requireRuntime).toHaveBeenCalledWith({
      feature: 'Receipt & Serial Label OCR',
      action: 'ai',
      slotId: OCR_SLOT_ID,
    });
    expect(submit).toHaveBeenCalledWith(
      { type: 'document-ocr', imageArtifactId: 'art-label-1', languages: ['en', 'zh'] },
      { selection: { slotId: OCR_SLOT_ID } },
    );
    expect(result).toEqual({
      status: 'completed',
      text: 'SONY WH-1000XM5\nS/N:99218',
    });
  });
});

describe('Local Homebox household session provisioning', () => {
  it('provisions bearer and attachment tokens into localStorage and reuses cached session', async () => {
    const storage = new Map<string, string>();
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, val: string) => { storage.set(key, val); },
        removeItem: (key: string) => { storage.delete(key); },
      },
    });

    const mockFetch = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          token: 'Bearer hb-local-token-abc123',
          attachmentToken: 'hb-att-token-xyz789',
          expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    ) as unknown as typeof fetch;

    const first = await ensureLocalHomeboxSession(mockFetch);
    expect(first.ready).toBe(true);
    expect(first.provisioned).toBe(true);
    expect(storage.get(HOMEBOX_LOCAL_TOKEN_KEY)).toBe('Bearer hb-local-token-abc123');
    expect(storage.get(HOMEBOX_LOCAL_ATTACHMENT_TOKEN_KEY)).toBe('hb-att-token-xyz789');

    // Second call sees valid cached token and skips network.
    const second = await ensureLocalHomeboxSession(mockFetch);
    expect(second.ready).toBe(true);
    expect(second.provisioned).toBe(false);
    expect(mockFetch).toHaveBeenCalledTimes(1);

    clearStoredLocalSession();
    expect(storage.size).toBe(0);
  });
});
