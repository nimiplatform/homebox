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
  const labeledMatch = text.match(
    /(?:^|[\r\n,;])\s*(?:location|room|storage location|stored at|位置|存放位置)\s*[:：]\s*([A-Za-z0-9\u4e00-\u9fff][A-Za-z0-9\u4e00-\u9fff\s'-]{1,60}?)(?:[\r\n.,;]|$)/iu,
  );
  if (labeledMatch?.[1]) {
    return labeledMatch[1].trim();
  }
  const match = text.match(/(?:stored in|located in|kept in|in the|in|存放在|放在)\s+([A-Za-z0-9\u4e00-\u9fff][A-Za-z0-9\u4e00-\u9fff\s'-]{1,50}?)(?:[\r\n.,;]|$)/iu);
  return match?.[1]?.trim() ?? '';
}

function extractStoreVendor(text: string): string {
  const match = text.match(/(?:at|from)\s+([A-Z][A-Za-z0-9&'. -]{1,35}?)(?:,|\.|;|\r|\n|\s+for\b|\s+with\b|\s+stored\b|$)/u);
  return match?.[1]?.trim() ?? '';
}

export function extractSerialNumberFromText(text: string): string {
  const match = text.match(/(?:S\/N|Serial(?:\s*(?:No\.?|Number|#))?|序列号)\s*[:：#-]?\s*([A-Za-z0-9][A-Za-z0-9._/-]{2,60})/iu);
  return match?.[1]?.trim().replace(/[.,;]+$/u, '') ?? '';
}

export function extractModelNumberFromText(text: string): string {
  const labeled = text.match(/(?:Model(?:\s*(?:No\.?|Number|#))?|M\/N|型号)\s*[:：#-]?\s*([A-Za-z0-9][A-Za-z0-9._/-]{1,40})/iu);
  if (labeled?.[1]) {
    const candidate = labeled[1].trim().replace(/[.,;]+$/u, '');
    if (!/^\d{4}-\d{2}-\d{2}$/u.test(candidate)) {
      return candidate;
    }
  }
  const serial = extractSerialNumberFromText(text);
  const firstLine = text.split(/\r?\n/u)[0] ?? '';
  const tokens = firstLine.match(/\b[A-Z]{1,6}-[A-Z0-9]{2,}[A-Z0-9-]*\b|\b[A-Z]{2,5}\d{2,}[A-Z0-9]*\b/gu) ?? [];
  for (const token of tokens) {
    if (serial && token.toLowerCase() === serial.toLowerCase()) continue;
    if (/^\d{4}-\d{2}-\d{2}$/u.test(token)) continue;
    return token;
  }
  return '';
}

export function extractManufacturerFromText(text: string): string {
  const labeled = text.match(/(?:^|[\r\n,;])\s*(?:manufacturer|brand|make|品牌)\s*[:：]\s*([A-Za-z0-9\u4e00-\u9fff][A-Za-z0-9\u4e00-\u9fff &'.-]{1,40}?)(?:[\r\n.,;]|$)/iu);
  return labeled?.[1]?.trim() ?? '';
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
      manufacturer: readString(parsedJson['manufacturer'], 255) || extractManufacturerFromText(fallbackPrompt),
      modelNumber: readString(parsedJson['modelNumber'], 255) || extractModelNumberFromText(fallbackPrompt),
      serialNumber: readString(parsedJson['serialNumber'], 255) || extractSerialNumberFromText(fallbackPrompt),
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

  const firstLine = trimmedPrompt.split(/\r?\n/u).map((line) => line.trim()).find(Boolean) ?? trimmedPrompt;
  const fallbackName = firstLine
    .replace(/\b(?:bought|purchased|for|at|from|stored in|located in)\b[\s\S]*$/iu, '')
    .trim()
    .slice(0, 120) || firstLine.slice(0, 120);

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
    manufacturer: extractManufacturerFromText(trimmedPrompt),
    modelNumber: extractModelNumberFromText(trimmedPrompt),
    serialNumber: extractSerialNumberFromText(trimmedPrompt),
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

export type StagedAttachmentType = 'receipt' | 'photo' | 'warranty' | 'manual' | 'attachment';

export interface StagedDraftAttachment {
  readonly id: string;
  readonly filename: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
  readonly contentFingerprint: string;
  readonly attachmentType: StagedAttachmentType;
  readonly includeOnSave: boolean;
  readonly file?: File | Blob;
  readonly bytes?: Uint8Array;
}

export type DuplicateMatchReason = 'serial-number' | 'model-number' | 'name-and-location';

export interface DuplicateInventoryMatch {
  readonly itemId: string;
  readonly itemName: string;
  readonly locationName: string;
  readonly modelNumber: string;
  readonly serialNumber: string;
  readonly matchReason: DuplicateMatchReason;
}

export type DuplicateResolutionChoice = 'update-existing' | 'create-new';

export function computeAttachmentFingerprint(filename: string, bytes: Uint8Array): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < bytes.length; i += 1) {
    const b = bytes[i] ?? 0;
    h1 ^= b;
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 ^= (b + (i & 0xff)) & 0xff;
    h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
  }
  const ext = filename.trim().toLowerCase().split('.').pop() ?? '';
  return `${bytes.length}:${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}:${ext}`;
}

export function normalizeAttachmentTitle(filename: string): string {
  return filename.trim().toLowerCase();
}

export function stageDraftAttachment(
  existing: readonly StagedDraftAttachment[],
  incoming: {
    readonly filename: string;
    readonly mimeType: string;
    readonly bytes: Uint8Array;
    readonly file?: File | Blob;
    readonly attachmentType?: StagedAttachmentType;
    readonly includeOnSave?: boolean;
  },
): { readonly attachments: StagedDraftAttachment[]; readonly deduplicated: boolean } {
  const filename = incoming.filename.trim() || 'receipt.png';
  const contentFingerprint = computeAttachmentFingerprint(filename, incoming.bytes);
  if (existing.some((entry) => entry.contentFingerprint === contentFingerprint)) {
    return { attachments: [...existing], deduplicated: true };
  }
  const staged: StagedDraftAttachment = {
    id: `att-${contentFingerprint}`,
    filename,
    mimeType: incoming.mimeType,
    sizeBytes: incoming.bytes.byteLength,
    contentFingerprint,
    attachmentType: incoming.attachmentType ?? 'receipt',
    includeOnSave: incoming.includeOnSave ?? true,
    ...(incoming.file ? { file: incoming.file } : {}),
    bytes: incoming.bytes,
  };
  return {
    attachments: [...existing, staged],
    deduplicated: false,
  };
}

export function resolveExistingLocationMatch(
  locationName: string,
  existingLocations: readonly InventoryLocationContext[],
): InventoryLocationContext | null {
  const needle = normalizeKey(locationName);
  if (!needle) {
    return null;
  }
  return existingLocations.find((loc) => normalizeKey(loc.name) === needle) ?? null;
}

export function findDuplicateInventoryItems(
  draft: {
    readonly name: string;
    readonly locationName?: string;
    readonly modelNumber?: string;
    readonly serialNumber?: string;
  },
  existingItems: readonly InventoryItemContext[],
): DuplicateInventoryMatch[] {
  const draftNameKey = normalizeKey(draft.name);
  const draftLocKey = normalizeKey(draft.locationName ?? '');
  const draftModelKey = normalizeKey(draft.modelNumber ?? '');
  const draftSerialKey = normalizeKey(draft.serialNumber ?? '');

  const rank: Record<DuplicateMatchReason, number> = {
    'serial-number': 0,
    'model-number': 1,
    'name-and-location': 2,
  };

  const matches: DuplicateInventoryMatch[] = [];
  for (const item of existingItems) {
    const itemNameKey = normalizeKey(item.name);
    const itemLocKey = normalizeKey(item.locationName);
    const itemModelKey = normalizeKey(item.modelNumber ?? '');
    const itemSerialKey = normalizeKey(item.serialNumber ?? '');

    let matchReason: DuplicateMatchReason | null = null;
    if (draftSerialKey && itemSerialKey && draftSerialKey === itemSerialKey) {
      matchReason = 'serial-number';
    } else if (
      draftModelKey
      && itemModelKey
      && draftModelKey === itemModelKey
      && (
        (draftNameKey && itemNameKey && (draftNameKey === itemNameKey || draftNameKey.includes(itemNameKey) || itemNameKey.includes(draftNameKey)))
        || (draftLocKey && itemLocKey && draftLocKey === itemLocKey)
      )
    ) {
      matchReason = 'model-number';
    } else if (
      draftNameKey
      && itemNameKey
      && draftNameKey === itemNameKey
      && draftLocKey
      && itemLocKey
      && draftLocKey === itemLocKey
    ) {
      matchReason = 'name-and-location';
    }

    if (matchReason) {
      matches.push({
        itemId: item.id,
        itemName: item.name,
        locationName: item.locationName,
        modelNumber: item.modelNumber ?? '',
        serialNumber: item.serialNumber ?? '',
        matchReason,
      });
    }
  }

  return matches.sort((a, b) => rank[a.matchReason] - rank[b.matchReason]);
}

export interface ReviewedInventoryDraftInput {
  readonly name: string;
  readonly description: string;
  readonly quantity: number;
  readonly locationId: string;
  readonly suggestedNewLocationName: string;
  readonly createNewLocation: boolean;
  readonly manufacturer: string;
  readonly modelNumber: string;
  readonly serialNumber: string;
  readonly purchasePrice: number;
  readonly purchaseDate: string;
  readonly purchaseFrom: string;
  readonly warrantyExpires: string;
  readonly warrantyDetails: string;
  readonly lifetimeWarranty: boolean;
  readonly insured: boolean;
  readonly notes: string;
  readonly tagIds: readonly string[];
  readonly attachments: readonly StagedDraftAttachment[];
  readonly requiresOcrConfirmation: boolean;
  readonly ocrConfirmedByUser: boolean;
  readonly duplicateResolution?: DuplicateResolutionChoice;
  readonly targetExistingItemId?: string;
}

export interface InventoryCommitGateway {
  readonly listLocations: () => Promise<readonly InventoryLocationContext[]>;
  readonly listExistingItems: () => Promise<readonly InventoryItemContext[]>;
  readonly createLocation: (name: string) => Promise<{ readonly id: string; readonly name: string }>;
  readonly createItem: (payload: {
    readonly name: string;
    readonly description: string;
    readonly parentId: string;
    readonly quantity: number;
    readonly manufacturer: string | null;
    readonly modelNumber: string | null;
    readonly tagIds: readonly string[];
  }) => Promise<{ readonly id: string; readonly raw: Record<string, unknown> }>;
  readonly getItem: (id: string) => Promise<{
    readonly id: string;
    readonly raw: Record<string, unknown>;
    readonly existingAttachmentTitles: readonly string[];
  }>;
  readonly updateItem: (id: string, payload: Record<string, unknown>) => Promise<void>;
  readonly addAttachment: (itemId: string, attachment: StagedDraftAttachment) => Promise<void>;
}

export type CommitReviewedDraftResult =
  | {
      readonly status: 'saved';
      readonly action: 'created' | 'updated-existing';
      readonly itemId: string;
      readonly locationId: string;
      readonly locationCreated: boolean;
      readonly locationDeduplicated: boolean;
      readonly uploadedAttachmentCount: number;
      readonly skippedDuplicateAttachmentCount: number;
    }
  | {
      readonly status: 'confirmation-required';
      readonly message: string;
    }
  | {
      readonly status: 'duplicate-resolution-required';
      readonly matches: readonly DuplicateInventoryMatch[];
      readonly message: string;
    };

export async function commitReviewedInventoryDraft(
  draft: ReviewedInventoryDraftInput,
  gateway: InventoryCommitGateway,
): Promise<CommitReviewedDraftResult> {
  // Fail-closed OCR confirmation boundary: OCR-extracted fields and attachments MUST be
  // explicitly reviewed and confirmed by the user before any inventory write occurs.
  if (draft.requiresOcrConfirmation && !draft.ocrConfirmedByUser) {
    return {
      status: 'confirmation-required',
      message: 'Review and confirm the OCR-extracted model number, location, and attachments before saving to inventory.',
    };
  }

  const trimmedName = draft.name.trim();
  if (!trimmedName) {
    throw new Error('Item name is required before saving to inventory.');
  }

  const [existingLocations, existingItems] = await Promise.all([
    gateway.listLocations(),
    gateway.listExistingItems(),
  ]);

  const resolvedLocationName = draft.createNewLocation
    ? draft.suggestedNewLocationName.trim()
    : (existingLocations.find((loc) => loc.id === draft.locationId)?.name ?? '');

  if (draft.createNewLocation && !resolvedLocationName) {
    throw new Error('Location name is required before saving to inventory.');
  }
  if (!draft.createNewLocation && !draft.locationId) {
    throw new Error('Location selection is required before saving to inventory.');
  }

  const duplicates = findDuplicateInventoryItems(
    {
      name: trimmedName,
      locationName: resolvedLocationName,
      modelNumber: draft.modelNumber,
      serialNumber: draft.serialNumber,
    },
    existingItems,
  );

  let updateTargetId: string | null = null;
  if (duplicates.length > 0) {
    if (!draft.duplicateResolution) {
      return {
        status: 'duplicate-resolution-required',
        matches: duplicates,
        message: `Potential duplicate inventory item detected (${duplicates[0]?.itemName}). Choose whether to update the existing item or create a new one.`,
      };
    }
    if (draft.duplicateResolution === 'update-existing') {
      const requestedMatch = draft.targetExistingItemId
        ? duplicates.find((match) => match.itemId === draft.targetExistingItemId)
        : undefined;
      updateTargetId = requestedMatch?.itemId ?? duplicates[0]?.itemId ?? null;
    }
  }

  // Deduplicate location creation case-insensitively before creating a new location.
  let targetLocationId = draft.locationId;
  let locationCreated = false;
  let locationDeduplicated = false;
  if (draft.createNewLocation) {
    const existingLocation = resolveExistingLocationMatch(resolvedLocationName, existingLocations);
    if (existingLocation) {
      targetLocationId = existingLocation.id;
      locationDeduplicated = true;
    } else {
      const createdLocation = await gateway.createLocation(resolvedLocationName);
      targetLocationId = createdLocation.id;
      locationCreated = true;
    }
  }

  const quantity = Math.max(1, Math.round(Number(draft.quantity) || 1));
  const purchasePrice = Number.isFinite(draft.purchasePrice) && draft.purchasePrice > 0
    ? Math.round(draft.purchasePrice * 100) / 100
    : 0;
  const tagIds = [...new Set(draft.tagIds.filter(Boolean))];

  let savedItemId: string;
  let action: 'created' | 'updated-existing';
  let existingAttachmentTitles: readonly string[] = [];

  if (updateTargetId) {
    const existingRecord = await gateway.getItem(updateTargetId);
    existingAttachmentTitles = existingRecord.existingAttachmentTitles;
    const raw = existingRecord.raw;
    const mergedTagIds = [...new Set([
      ...(Array.isArray(raw['tags'])
        ? (raw['tags'] as Array<{ id?: unknown }>).map((tag) => (typeof tag?.id === 'string' ? tag.id : '')).filter(Boolean)
        : []),
      ...tagIds,
    ])];

    await gateway.updateItem(updateTargetId, {
      ...raw,
      name: trimmedName,
      description: draft.description.trim() || (typeof raw['description'] === 'string' ? raw['description'] : ''),
      quantity,
      parentId: targetLocationId,
      locationId: null,
      tagIds: mergedTagIds,
      manufacturer: draft.manufacturer.trim() || (typeof raw['manufacturer'] === 'string' ? raw['manufacturer'] : ''),
      modelNumber: draft.modelNumber.trim() || (typeof raw['modelNumber'] === 'string' ? raw['modelNumber'] : ''),
      serialNumber: draft.serialNumber.trim() || (typeof raw['serialNumber'] === 'string' ? raw['serialNumber'] : ''),
      purchasePrice: purchasePrice > 0 ? purchasePrice : (typeof raw['purchasePrice'] === 'number' ? raw['purchasePrice'] : 0),
      purchaseFrom: draft.purchaseFrom.trim() || (typeof raw['purchaseFrom'] === 'string' ? raw['purchaseFrom'] : ''),
      purchaseDate: draft.purchaseDate.trim() || raw['purchaseDate'],
      warrantyExpires: draft.warrantyExpires.trim() || raw['warrantyExpires'],
      warrantyDetails: draft.warrantyDetails.trim() || (typeof raw['warrantyDetails'] === 'string' ? raw['warrantyDetails'] : ''),
      lifetimeWarranty: draft.lifetimeWarranty || raw['lifetimeWarranty'] === true,
      insured: draft.insured || raw['insured'] === true,
      notes: draft.notes.trim() || (typeof raw['notes'] === 'string' ? raw['notes'] : ''),
      soldPrice: typeof raw['soldPrice'] === 'number' ? raw['soldPrice'] : 0,
    });
    savedItemId = updateTargetId;
    action = 'updated-existing';
  } else {
    const created = await gateway.createItem({
      name: trimmedName,
      description: draft.description.trim(),
      parentId: targetLocationId,
      quantity,
      manufacturer: draft.manufacturer.trim() || null,
      modelNumber: draft.modelNumber.trim() || null,
      tagIds,
    });
    savedItemId = created.id;
    action = 'created';

    const needsExtendedUpdate = Boolean(
      purchasePrice > 0
      || draft.purchaseDate.trim()
      || draft.purchaseFrom.trim()
      || draft.warrantyExpires.trim()
      || draft.warrantyDetails.trim()
      || draft.lifetimeWarranty
      || draft.serialNumber.trim()
      || draft.insured
      || draft.notes.trim(),
    );

    if (needsExtendedUpdate) {
      await gateway.updateItem(created.id, {
        ...created.raw,
        name: trimmedName,
        description: draft.description.trim(),
        quantity,
        parentId: targetLocationId,
        locationId: null,
        tagIds,
        manufacturer: draft.manufacturer.trim(),
        modelNumber: draft.modelNumber.trim(),
        serialNumber: draft.serialNumber.trim(),
        purchasePrice,
        purchaseFrom: draft.purchaseFrom.trim(),
        purchaseDate: draft.purchaseDate.trim() || created.raw['purchaseDate'],
        warrantyExpires: draft.warrantyExpires.trim() || created.raw['warrantyExpires'],
        warrantyDetails: draft.warrantyDetails.trim(),
        lifetimeWarranty: draft.lifetimeWarranty,
        insured: draft.insured,
        notes: draft.notes.trim(),
        soldPrice: typeof created.raw['soldPrice'] === 'number' ? created.raw['soldPrice'] : 0,
      });
    }
  }

  const seenTitles = new Set(existingAttachmentTitles.map(normalizeAttachmentTitle));
  const seenFingerprints = new Set<string>();
  let uploadedAttachmentCount = 0;
  let skippedDuplicateAttachmentCount = 0;

  for (const attachment of draft.attachments) {
    if (!attachment.includeOnSave) {
      continue;
    }
    const normalizedTitle = normalizeAttachmentTitle(attachment.filename);
    if (seenFingerprints.has(attachment.contentFingerprint) || seenTitles.has(normalizedTitle)) {
      skippedDuplicateAttachmentCount += 1;
      continue;
    }
    await gateway.addAttachment(savedItemId, attachment);
    seenFingerprints.add(attachment.contentFingerprint);
    seenTitles.add(normalizedTitle);
    uploadedAttachmentCount += 1;
  }

  return {
    status: 'saved',
    action,
    itemId: savedItemId,
    locationId: targetLocationId,
    locationCreated,
    locationDeduplicated,
    uploadedAttachmentCount,
    skippedDuplicateAttachmentCount,
  };
}
