import {
  isNimiConnectionRequiredResult,
  requireNimiRuntime,
  type NimiRequireRuntimeBlockedResult,
} from '@nimiplatform/app-shell';
import type {
  NimiDocumentOcr,
  NimiLocalAppArtifactUploadMime,
  NimiLocalAppTextMessage,
} from '@nimiplatform/sdk';

export type HomeboxAssistantMode = 'catalog' | 'audit';

export const CATALOGER_SLOT_ID = 'cataloger';
export const OCR_SLOT_ID = 'ocr';

export interface InventoryLocationContext {
  readonly id: string;
  readonly name: string;
  readonly description?: string;
  readonly itemCount?: number;
}

export interface InventoryTagContext {
  readonly id: string;
  readonly name: string;
}

export interface InventoryItemContext {
  readonly id: string;
  readonly name: string;
  readonly locationName: string;
  readonly quantity: number;
  readonly purchasePrice: number;
  readonly insured: boolean;
  readonly tags: readonly string[];
  readonly serialNumber?: string;
  readonly modelNumber?: string;
  readonly manufacturer?: string;
  readonly purchaseDate?: string;
  readonly purchaseFrom?: string;
  readonly warrantyExpires?: string;
  readonly lifetimeWarranty?: boolean;
}

export interface InventoryContextSnapshot {
  readonly currencyCode: string;
  readonly todayIso: string;
  readonly totalItems: number;
  readonly totalValue: number;
  readonly locations: readonly InventoryLocationContext[];
  readonly tags: readonly InventoryTagContext[];
  readonly items: readonly InventoryItemContext[];
}

export interface ParsedHomeboxItemDraft {
  readonly name: string;
  readonly description: string;
  readonly quantity: number;
  readonly locationId: string;
  readonly locationName: string;
  readonly createNewLocation: boolean;
  readonly manufacturer: string;
  readonly modelNumber: string;
  readonly serialNumber: string;
  readonly purchasePrice: number | null;
  readonly purchaseDate: string;
  readonly purchaseFrom: string;
  readonly warrantyExpires: string;
  readonly warrantyDetails: string;
  readonly lifetimeWarranty: boolean;
  readonly insured: boolean;
  readonly notes: string;
  readonly tagIds: readonly string[];
  readonly tagNames: readonly string[];
}

export type CatalogerStreamRunResult =
  | {
      readonly status: 'completed';
      readonly text: string;
      readonly draft: ParsedHomeboxItemDraft | null;
    }
  | {
      readonly status: 'canceled';
      readonly text: string;
    }
  | {
      readonly status: 'connection-required';
      readonly blocked: NimiRequireRuntimeBlockedResult;
    }
  | {
      readonly status: 'failed';
      readonly message: string;
      readonly text: string;
    };

export type ReceiptOrLabelOcrRunResult =
  | {
      readonly status: 'completed';
      readonly text: string;
    }
  | {
      readonly status: 'canceled';
    }
  | {
      readonly status: 'connection-required';
      readonly blocked: NimiRequireRuntimeBlockedResult;
    }
  | {
      readonly status: 'failed';
      readonly message: string;
    };

export function buildCatalogParseMessages(
  promptText: string,
  inventory: InventoryContextSnapshot,
): NimiLocalAppTextMessage[] {
  const locationLines = inventory.locations.length > 0
    ? inventory.locations.map((loc) => `- ${loc.name} (id=${loc.id})`).join('\n')
    : '- Living Room\n- Office\n- Garage';

  const tagLines = inventory.tags.length > 0
    ? inventory.tags.map((tag) => `- ${tag.name} (id=${tag.id})`).join('\n')
    : '- Electronics\n- Appliances\n- General\n- Important';

  const systemText = [
    'You are the Homebox AI Home Cataloger & Warranty Assistant.',
    'Convert the user\'s item note, purchase details, or OCR receipt text into a structured Homebox inventory item draft.',
    `Today's date is ${inventory.todayIso}. Household currency is ${inventory.currencyCode}.`,
    '',
    'Existing Locations:',
    locationLines,
    '',
    'Existing Tags:',
    tagLines,
    '',
    'Respond with ONE concise confirmation sentence followed by a fenced ```json block with this exact schema:',
    '{',
    '  "name": "Sony WH-1000XM5 Headphones",',
    '  "description": "Wireless noise-canceling over-ear headphones",',
    '  "quantity": 1,',
    '  "locationName": "Study Desk Drawer",',
    '  "locationId": "<matching id from Existing Locations, or empty string if a new room/container was requested>",',
    '  "manufacturer": "Sony",',
    '  "modelNumber": "WH-1000XM5",',
    '  "serialNumber": "",',
    '  "purchasePrice": 349.00,',
    '  "purchaseDate": "2026-03-10",',
    '  "purchaseFrom": "Best Buy",',
    '  "warrantyExpires": "2028-03-10",',
    '  "warrantyDetails": "2-year warranty",',
    '  "lifetimeWarranty": false,',
    '  "insured": false,',
    '  "notes": "",',
    '  "tagNames": ["Electronics"],',
    '  "tagIds": ["<matching ids from Existing Tags>"]',
    '}',
    'Rules:',
    '- Use YYYY-MM-DD for purchaseDate and warrantyExpires (empty string if unknown).',
    '- If the user states a warranty length (e.g. "2-year warranty") and a purchaseDate, compute warrantyExpires accurately.',
    '- If the user names a specific new room/container (like "Study Desk Drawer") not in Existing Locations, put that exact name in locationName and leave locationId as "".',
    '- Use a positive number or null for purchasePrice. Keep name concise and factual.',
  ].join('\n');

  return [
    { role: 'system', text: systemText },
    { role: 'user', text: promptText.trim() },
  ];
}

export function buildInventoryAuditMessages(
  promptText: string,
  inventory: InventoryContextSnapshot,
): NimiLocalAppTextMessage[] {
  const locationLines = inventory.locations.length > 0
    ? inventory.locations
        .map((loc) => `- ${loc.name}: ${loc.itemCount ?? 0} item(s)`)
        .join('\n')
    : '- No locations recorded yet';

  let insuredCount = 0;
  let insuredValue = 0;
  let uninsuredValue = 0;
  let missingPriceCount = 0;
  let missingSerialCount = 0;

  for (const item of inventory.items) {
    const lineValue = (Number.isFinite(item.purchasePrice) ? item.purchasePrice : 0) * Math.max(1, item.quantity || 1);
    if (item.insured) {
      insuredCount += 1;
      insuredValue += lineValue;
    } else {
      uninsuredValue += lineValue;
    }
    if (!item.purchasePrice || item.purchasePrice <= 0) {
      missingPriceCount += 1;
    }
    if (!item.serialNumber?.trim()) {
      missingSerialCount += 1;
    }
  }

  const itemLines = inventory.items.length > 0
    ? inventory.items
        .slice(0, 40)
        .map((item) => {
          const parts = [
            item.name,
            `qty=${item.quantity}`,
            `loc=${item.locationName || 'Unassigned'}`,
            `price=${item.purchasePrice > 0 ? `${item.purchasePrice.toFixed(2)} ${inventory.currencyCode}` : 'unknown'}`,
            item.insured ? 'insured' : 'uninsured',
          ];
          if (item.warrantyExpires) parts.push(`warrantyUntil=${item.warrantyExpires}`);
          if (item.lifetimeWarranty) parts.push('lifetimeWarranty');
          if (item.serialNumber) parts.push(`S/N=${item.serialNumber}`);
          if (item.modelNumber) parts.push(`model=${item.modelNumber}`);
          if (item.tags.length > 0) parts.push(`tags=[${item.tags.join(', ')}]`);
          return `- ${parts.join(' | ')}`;
        })
        .join('\n')
    : '- No inventory items recorded yet';

  const systemText = [
    'You are the Homebox AI Home Cataloger & Warranty Assistant generating a grounded household inventory audit and insurance summary.',
    `Today's date is ${inventory.todayIso}. Currency: ${inventory.currencyCode}.`,
    'Base every number and recommendation strictly on the local Homebox snapshot below. Never invent items.',
    '',
    `Summary Metrics: ${inventory.totalItems} total items, total recorded value ${inventory.totalValue.toFixed(2)} ${inventory.currencyCode}.`,
    `Sampled Coverage (${inventory.items.length} items): ${insuredCount} insured (${insuredValue.toFixed(2)} ${inventory.currencyCode}), uninsured value ${uninsuredValue.toFixed(2)} ${inventory.currencyCode}, ${missingPriceCount} missing purchase price, ${missingSerialCount} missing serial number.`,
    '',
    'Locations:',
    locationLines,
    '',
    'Inventory Items:',
    itemLines,
  ].join('\n');

  const question = promptText.trim()
    || 'Provide a concise household inventory audit, insurance coverage summary, upcoming warranty expirations, and documentation gaps.';

  return [
    { role: 'system', text: systemText },
    { role: 'user', text: question },
  ];
}

function normalizeKey(value: string): string {
  return value.trim().toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff]+/gu, ' ').trim();
}

function extractJsonObjectFromText(rawText: string): Record<string, unknown> | null {
  const fencedMatches = [...rawText.matchAll(/```(?:json)?\s*([\s\S]*?)```/giu)];
  for (const match of fencedMatches) {
    const body = match[1]?.trim();
    if (!body) continue;
    try {
      const parsed = JSON.parse(body);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      // Try next block.
    }
  }

  const firstBrace = rawText.indexOf('{');
  const lastBrace = rawText.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    try {
      const parsed = JSON.parse(rawText.slice(firstBrace, lastBrace + 1));
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      return null;
    }
  }

  return null;
}

function readString(raw: unknown, maxLen = 255): string {
  if (typeof raw !== 'string') return '';
  return raw.trim().slice(0, maxLen);
}

function readPositiveNumber(raw: unknown): number | null {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    return Math.round(raw * 100) / 100;
  }
  if (typeof raw === 'string') {
    const cleaned = raw.replace(/[^0-9.,-]/gu, '').replace(/,/gu, '');
    const parsed = Number.parseFloat(cleaned);
    if (Number.isFinite(parsed) && parsed > 0) {
      return Math.round(parsed * 100) / 100;
    }
  }
  return null;
}

function normalizeIsoDate(raw: unknown): string {
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    const match = trimmed.match(/^(\d{4}-\d{2}-\d{2})/u);
    if (match?.[1]) {
      return match[1];
    }
  }
  return '';
}

export function addYearsToIsoDate(isoDate: string, years: number): string {
  const match = isoDate.match(/^(\d{4})-(\d{2})-(\d{2})$/u);
  if (!match || !Number.isFinite(years) || years <= 0) return '';
  const year = Number(match[1]) + Math.round(years);
  return `${String(year).padStart(4, '0')}-${match[2]}-${match[3]}`;
}

function extractPriceFromFreeText(text: string): number | null {
  const symbolMatch = text.match(/(?:[$€£¥]|USD|EUR|GBP|CNY|RMB)\s*([0-9]+(?:,[0-9]{3})*(?:\.[0-9]{1,2})?)/iu);
  if (symbolMatch?.[1]) {
    return readPositiveNumber(symbolMatch[1]);
  }
  const suffixMatch = text.match(/([0-9]+(?:,[0-9]{3})*(?:\.[0-9]{1,2})?)\s*(?:dollars?|usd|eur|gbp|cny|rmb|元|块)/iu);
  if (suffixMatch?.[1]) {
    return readPositiveNumber(suffixMatch[1]);
  }
  return null;
}

function extractIsoDateFromText(text: string): string {
  const match = text.match(/\b(20\d{2}-\d{2}-\d{2})\b/u);
  return match?.[1] ?? '';
}

function extractWarrantyYearsFromText(text: string): number | null {
  const match = text.match(/(\d+)\s*[- ]?(?:year|yr|年)\s*(?:warranty|保修)/iu);
  if (!match?.[1]) return null;
  const parsed = Number.parseInt(match[1], 10);
  return Number.isFinite(parsed) && parsed > 0 && parsed <= 50 ? parsed : null;
}

function extractStoredInLocation(text: string): string {
  const match = text.match(/(?:stored in|located in|kept in|in the|in|存放在|放在)\s+([A-Za-z0-9\u4e00-\u9fff][A-Za-z0-9\u4e00-\u9fff\s'-]{1,50}?)(?:[.,;]|$)/iu);
  return match?.[1]?.trim() ?? '';
}

function extractStoreVendor(text: string): string {
  const match = text.match(/(?:at|from)\s+([A-Z][A-Za-z0-9&'. -]{1,35}?)(?:,|\.|;|\s+for\b|\s+with\b|\s+stored\b|$)/u);
  return match?.[1]?.trim() ?? '';
}

const TAG_KEYWORD_HINTS: ReadonlyArray<readonly [RegExp, readonly string[]]> = [
  [/headphone|laptop|phone|monitor|camera|tv|speaker|router|console|sony|apple|samsung|dell|lenovo|耳机|电脑|手机|显示器/iu, ['electronics']],
  [/vacuum|dyson|fridge|refrigerator|washer|dryer|dishwasher|microwave|coffee|espresso|blender|oven|吸尘器|冰箱|洗衣机|家电/iu, ['appliances']],
  [/sensor|zigbee|z-wave|matter|smart|hub|thermostat|hue|iot|智能/iu, ['iot']],
  [/server|nas|synology|ups|switch|rack|proxmox|服务器/iu, ['servers']],
  [/insured|passport|safe|jewelry|deed|important|warranty|保险|贵重/iu, ['important']],
];

function matchLocation(
  candidateId: string,
  candidateName: string,
  locations: readonly InventoryLocationContext[],
): { readonly locationId: string; readonly locationName: string; readonly createNewLocation: boolean } {
  if (candidateId) {
    const byId = locations.find((loc) => loc.id === candidateId);
    if (byId) {
      return { locationId: byId.id, locationName: byId.name, createNewLocation: false };
    }
  }

  if (candidateName) {
    const needle = normalizeKey(candidateName);
    const exact = locations.find((loc) => normalizeKey(loc.name) === needle);
    if (exact) {
      return { locationId: exact.id, locationName: exact.name, createNewLocation: false };
    }
    // Preserve an explicitly named new room/container (e.g. "Study Desk Drawer")
    // so the user can create it directly or pick an existing room in the review form.
    return { locationId: '', locationName: candidateName, createNewLocation: true };
  }

  const first = locations[0];
  return first
    ? { locationId: first.id, locationName: first.name, createNewLocation: false }
    : { locationId: '', locationName: '', createNewLocation: false };
}

function matchTags(
  candidateIds: unknown,
  candidateNames: unknown,
  contextText: string,
  tags: readonly InventoryTagContext[],
): { readonly tagIds: string[]; readonly tagNames: string[] } {
  const matched = new Map<string, string>();

  if (Array.isArray(candidateIds)) {
    for (const rawId of candidateIds) {
      if (typeof rawId !== 'string') continue;
      const found = tags.find((tag) => tag.id === rawId);
      if (found) matched.set(found.id, found.name);
    }
  }

  if (Array.isArray(candidateNames)) {
    for (const rawName of candidateNames) {
      if (typeof rawName !== 'string') continue;
      const needle = normalizeKey(rawName);
      const found = tags.find((tag) => normalizeKey(tag.name) === needle);
      if (found) matched.set(found.id, found.name);
    }
  }

  if (matched.size === 0) {
    for (const [pattern, names] of TAG_KEYWORD_HINTS) {
      if (!pattern.test(contextText)) continue;
      for (const target of names) {
        const found = tags.find((tag) => normalizeKey(tag.name) === normalizeKey(target));
        if (found) matched.set(found.id, found.name);
      }
    }
  }

  return {
    tagIds: [...matched.keys()],
    tagNames: [...matched.values()],
  };
}

export function parseItemDraftFromOutput(
  rawOutput: string,
  inventory: InventoryContextSnapshot,
  fallbackPrompt = '',
): ParsedHomeboxItemDraft | null {
  const parsedJson = extractJsonObjectFromText(rawOutput);
  const contextText = `${fallbackPrompt} ${rawOutput}`.trim();

  if (parsedJson) {
    const name = readString(parsedJson['name'], 255) || fallbackPrompt.trim().split(/[,.\n]/u)[0]?.trim().slice(0, 120) || '';
    if (!name) return null;

    const quantityRaw = parsedJson['quantity'];
    const quantity = typeof quantityRaw === 'number' && Number.isFinite(quantityRaw) && quantityRaw > 0
      ? Math.round(quantityRaw)
      : 1;

    const locMatch = matchLocation(
      readString(parsedJson['locationId'], 64),
      readString(parsedJson['locationName'], 120) || extractStoredInLocation(fallbackPrompt),
      inventory.locations,
    );

    const purchaseDate = normalizeIsoDate(parsedJson['purchaseDate']) || extractIsoDateFromText(fallbackPrompt);
    const warrantyYears = extractWarrantyYearsFromText(contextText);
    const warrantyExpires = normalizeIsoDate(parsedJson['warrantyExpires'])
      || (purchaseDate && warrantyYears ? addYearsToIsoDate(purchaseDate, warrantyYears) : '');
    const warrantyDetails = readString(parsedJson['warrantyDetails'], 1000)
      || (warrantyYears ? `${warrantyYears}-year warranty` : '');

    const tagMatch = matchTags(
      parsedJson['tagIds'],
      parsedJson['tagNames'],
      `${name} ${contextText}`,
      inventory.tags,
    );

    const purchasePrice = readPositiveNumber(parsedJson['purchasePrice']) ?? extractPriceFromFreeText(fallbackPrompt);

    return {
      name,
      description: readString(parsedJson['description'], 1000),
      quantity,
      locationId: locMatch.locationId,
      locationName: locMatch.locationName,
      createNewLocation: locMatch.createNewLocation,
      manufacturer: readString(parsedJson['manufacturer'], 255),
      modelNumber: readString(parsedJson['modelNumber'], 255),
      serialNumber: readString(parsedJson['serialNumber'], 255),
      purchasePrice,
      purchaseDate,
      purchaseFrom: readString(parsedJson['purchaseFrom'], 255) || extractStoreVendor(fallbackPrompt),
      warrantyExpires,
      warrantyDetails,
      lifetimeWarranty: parsedJson['lifetimeWarranty'] === true,
      insured: parsedJson['insured'] === true || /\binsured\b/iu.test(fallbackPrompt),
      notes: readString(parsedJson['notes'], 1000),
      tagIds: tagMatch.tagIds,
      tagNames: tagMatch.tagNames,
    };
  }

  const trimmedPrompt = fallbackPrompt.trim();
  if (!trimmedPrompt) {
    return null;
  }

  const fallbackName = trimmedPrompt
    .replace(/\b(?:bought|purchased|for|at|from|stored in|located in)\b[\s\S]*$/iu, '')
    .trim()
    .slice(0, 120) || trimmedPrompt.slice(0, 120);

  const purchaseDate = extractIsoDateFromText(trimmedPrompt);
  const warrantyYears = extractWarrantyYearsFromText(trimmedPrompt);
  const warrantyExpires = purchaseDate && warrantyYears ? addYearsToIsoDate(purchaseDate, warrantyYears) : '';
  const locMatch = matchLocation('', extractStoredInLocation(trimmedPrompt), inventory.locations);
  const tagMatch = matchTags([], [], contextText, inventory.tags);

  return {
    name: fallbackName,
    description: trimmedPrompt.slice(0, 1000),
    quantity: 1,
    locationId: locMatch.locationId,
    locationName: locMatch.locationName,
    createNewLocation: locMatch.createNewLocation,
    manufacturer: '',
    modelNumber: '',
    serialNumber: '',
    purchasePrice: extractPriceFromFreeText(trimmedPrompt),
    purchaseDate,
    purchaseFrom: extractStoreVendor(trimmedPrompt),
    warrantyExpires,
    warrantyDetails: warrantyYears ? `${warrantyYears}-year warranty` : '',
    lifetimeWarranty: /\blifetime warranty\b/iu.test(trimmedPrompt),
    insured: /\binsured\b/iu.test(trimmedPrompt),
    notes: '',
    tagIds: tagMatch.tagIds,
    tagNames: tagMatch.tagNames,
  };
}

export function formatDocumentOcrText(ocr: NimiDocumentOcr | undefined): string {
  if (!ocr || !Array.isArray(ocr.words) || ocr.words.length === 0) {
    return '';
  }

  const sorted = [...ocr.words].sort((a, b) => {
    if (a.blockIndex !== b.blockIndex) return a.blockIndex - b.blockIndex;
    if (a.lineIndex !== b.lineIndex) return a.lineIndex - b.lineIndex;
    return a.box.x1 - b.box.x1;
  });

  const lines: string[] = [];
  let currentKey = '';
  let currentTokens: string[] = [];

  for (const word of sorted) {
    const key = `${word.blockIndex}:${word.lineIndex}`;
    const token = word.text.trim();
    if (!token) continue;
    if (key !== currentKey) {
      if (currentTokens.length > 0) {
        lines.push(currentTokens.join(' '));
      }
      currentKey = key;
      currentTokens = [token];
    } else {
      currentTokens.push(token);
    }
  }

  if (currentTokens.length > 0) {
    lines.push(currentTokens.join(' '));
  }

  return lines.join('\n').trim();
}

export interface RunHomeboxCatalogerStreamOptions {
  readonly mode: HomeboxAssistantMode;
  readonly promptText: string;
  readonly inventoryContext: InventoryContextSnapshot;
  readonly signal?: AbortSignal;
  readonly onDelta?: (accumulatedText: string) => void;
  readonly requireRuntime?: typeof requireNimiRuntime;
}

export async function runHomeboxCatalogerStream(
  options: RunHomeboxCatalogerStreamOptions,
): Promise<CatalogerStreamRunResult> {
  const requireRuntime = options.requireRuntime ?? requireNimiRuntime;
  const runtimeResult = await requireRuntime({
    feature: 'AI Home Cataloger & Warranty Assistant',
    action: 'ai',
    slotId: CATALOGER_SLOT_ID,
  });

  if (isNimiConnectionRequiredResult(runtimeResult)) {
    return {
      status: 'connection-required',
      blocked: runtimeResult,
    };
  }

  if (!runtimeResult.ok) {
    return {
      status: 'failed',
      message: 'Nimi Runtime is unavailable.',
      text: '',
    };
  }

  const { scope } = runtimeResult;
  const messages = options.mode === 'catalog'
    ? buildCatalogParseMessages(options.promptText, options.inventoryContext)
    : buildInventoryAuditMessages(options.promptText, options.inventoryContext);

  if (options.signal?.aborted || scope.signal.aborted) {
    return { status: 'canceled', text: '' };
  }

  const stream = await scope.client.ai.text.streamTurn({
    selection: { slotId: CATALOGER_SLOT_ID },
    messages,
    temperature: options.mode === 'catalog' ? 0.15 : 0.35,
    maxTokens: 1400,
  });

  let accumulated = '';
  let canceled = false;

  const cancelStream = (): void => {
    if (canceled) return;
    canceled = true;
    void Promise.resolve(stream.cancel()).catch(() => undefined);
  };

  options.signal?.addEventListener('abort', cancelStream, { once: true });
  scope.signal.addEventListener('abort', cancelStream, { once: true });

  try {
    for await (const event of stream) {
      if (canceled || options.signal?.aborted || scope.signal.aborted) {
        cancelStream();
        return { status: 'canceled', text: accumulated };
      }

      if (event.type === 'delta') {
        accumulated += event.text;
        options.onDelta?.(accumulated);
      } else if (event.type === 'failed') {
        return {
          status: 'failed',
          message: event.actionHint || event.reasonCode || 'AI generation failed.',
          text: accumulated,
        };
      } else if (event.type === 'completed') {
        break;
      }
    }

    if (canceled || options.signal?.aborted || scope.signal.aborted) {
      return { status: 'canceled', text: accumulated };
    }

    const draft = options.mode === 'catalog'
      ? parseItemDraftFromOutput(accumulated, options.inventoryContext, options.promptText)
      : null;

    return {
      status: 'completed',
      text: accumulated,
      draft,
    };
  } catch (error) {
    if (canceled || options.signal?.aborted || scope.signal.aborted) {
      return { status: 'canceled', text: accumulated };
    }
    return {
      status: 'failed',
      message: error instanceof Error ? error.message : 'AI request failed.',
      text: accumulated,
    };
  } finally {
    options.signal?.removeEventListener('abort', cancelStream);
    scope.signal.removeEventListener('abort', cancelStream);
  }
}

export interface RunReceiptOrLabelOcrOptions {
  readonly fileBytes: Uint8Array;
  readonly mimeType: Extract<NimiLocalAppArtifactUploadMime, 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif'>;
  readonly signal?: AbortSignal;
  readonly requireRuntime?: typeof requireNimiRuntime;
}

export async function runReceiptOrLabelOcr(
  options: RunReceiptOrLabelOcrOptions,
): Promise<ReceiptOrLabelOcrRunResult> {
  const requireRuntime = options.requireRuntime ?? requireNimiRuntime;
  const runtimeResult = await requireRuntime({
    feature: 'Receipt & Serial Label OCR',
    action: 'ai',
    slotId: OCR_SLOT_ID,
  });

  if (isNimiConnectionRequiredResult(runtimeResult)) {
    return {
      status: 'connection-required',
      blocked: runtimeResult,
    };
  }

  if (!runtimeResult.ok) {
    return {
      status: 'failed',
      message: 'Nimi Runtime is unavailable.',
    };
  }

  const { scope } = runtimeResult;
  if (options.signal?.aborted || scope.signal.aborted) {
    return { status: 'canceled' };
  }

  let activeJobId: string | null = null;
  let canceled = false;

  const handleAbort = (): void => {
    canceled = true;
    if (activeJobId) {
      void scope.client.ai.scenarioJobs.cancel(activeJobId, 'user-canceled').catch(() => undefined);
    }
  };

  options.signal?.addEventListener('abort', handleAbort, { once: true });
  scope.signal.addEventListener('abort', handleAbort, { once: true });

  try {
    const uploaded = await scope.client.ai.artifacts.uploadStream({
      body: options.fileBytes,
      mimeType: options.mimeType,
      signal: options.signal,
    });

    if (canceled || options.signal?.aborted || scope.signal.aborted) {
      return { status: 'canceled' };
    }

    const submitted = await scope.client.ai.scenarioJobs.submit(
      {
        type: 'document-ocr',
        imageArtifactId: uploaded.artifactId,
        languages: ['en', 'zh'],
      },
      {
        selection: { slotId: OCR_SLOT_ID },
      },
    );
    activeJobId = submitted.job.jobId;

    const subscription = await scope.client.ai.scenarioJobs.subscribe(activeJobId);
    const cancelSubscription = (): void => {
      void Promise.resolve(subscription.cancel()).catch(() => undefined);
    };
    options.signal?.addEventListener('abort', cancelSubscription, { once: true });
    scope.signal.addEventListener('abort', cancelSubscription, { once: true });

    try {
      for await (const event of subscription) {
        if (canceled || options.signal?.aborted || scope.signal.aborted) {
          return { status: 'canceled' };
        }
        if (event.eventType === 'completed') {
          break;
        }
        if (event.eventType === 'failed' || event.eventType === 'canceled' || event.eventType === 'timeout') {
          return event.eventType === 'canceled'
            ? { status: 'canceled' }
            : { status: 'failed', message: `Receipt OCR ${event.eventType}.` };
        }
      }
    } finally {
      options.signal?.removeEventListener('abort', cancelSubscription);
      scope.signal.removeEventListener('abort', cancelSubscription);
    }

    if (canceled || options.signal?.aborted || scope.signal.aborted) {
      return { status: 'canceled' };
    }

    const jobResult = await scope.client.ai.scenarioJobs.get(activeJobId);
    const extractedText = formatDocumentOcrText(jobResult.documentOcr);
    if (!extractedText) {
      return {
        status: 'failed',
        message: 'No readable text was detected in the uploaded image.',
      };
    }

    return {
      status: 'completed',
      text: extractedText,
    };
  } catch (error) {
    if (canceled || options.signal?.aborted || scope.signal.aborted) {
      return { status: 'canceled' };
    }
    return {
      status: 'failed',
      message: error instanceof Error ? error.message : 'Receipt OCR failed.',
    };
  } finally {
    options.signal?.removeEventListener('abort', handleAbort);
    scope.signal.removeEventListener('abort', handleAbort);
  }
}
