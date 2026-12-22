<template>
  <Teleport to="body">
    <div
      v-if="open"
      class="fixed inset-0 z-40 flex items-center justify-center bg-black/60 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="nimi-homebox-ai-title"
      @click.self="handleBackdropClose"
    >
      <div
        class="flex max-h-[90vh] w-full max-w-2xl flex-col overflow-hidden rounded-lg border bg-background text-foreground shadow-xl"
      >
        <!-- Header -->
        <div class="flex flex-wrap items-center justify-between gap-2 border-b px-5 py-3.5">
          <div class="flex items-center gap-2">
            <MdiAutoFix class="size-5 text-primary" aria-hidden="true" />
            <h2 id="nimi-homebox-ai-title" class="text-base font-semibold">
              AI Home Cataloger
            </h2>
          </div>

          <div class="flex items-center gap-2">
            <nimi-model-pill slot-id="cataloger" />
            <Button
              type="button"
              variant="ghost"
              size="icon"
              class="size-8"
              aria-label="Close"
              :disabled="running || ocrRunning || saving"
              @click="closeDialog"
            >
              <MdiClose class="size-4" aria-hidden="true" />
            </Button>
          </div>
        </div>

        <!-- Body -->
        <div class="flex flex-col gap-3.5 overflow-y-auto px-5 py-4">
          <!-- Mode toggle & optional OCR trigger -->
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div class="inline-flex rounded-md border bg-muted/40 p-0.5">
              <Button
                type="button"
                size="sm"
                :variant="mode === 'catalog' ? 'default' : 'ghost'"
                :disabled="running || ocrRunning || saving"
                @click="mode = 'catalog'"
              >
                Catalog Item
              </Button>
              <Button
                type="button"
                size="sm"
                :variant="mode === 'audit' ? 'default' : 'ghost'"
                :disabled="running || ocrRunning || saving"
                @click="mode = 'audit'"
              >
                Inventory Audit
              </Button>
            </div>

            <Button
              v-if="mode === 'catalog'"
              type="button"
              variant="outline"
              size="sm"
              :disabled="running || ocrRunning || saving"
              @click="openReceiptPicker"
            >
              <MdiCameraOutline class="mr-1.5 size-4" aria-hidden="true" />
              {{ ocrRunning ? "Scanning..." : "Scan Receipt / Label" }}
            </Button>
          </div>

          <!-- Prompt input -->
          <div class="flex flex-col gap-1.5">
            <Label for="nimi-homebox-prompt-input" class="text-sm font-medium">
              {{
                mode === "catalog"
                  ? "Describe an item, purchase receipt, or warranty note"
                  : "Ask for an inventory audit, warranty check, or insurance summary"
              }}
            </Label>
            <Textarea
              id="nimi-homebox-prompt-input"
              v-model="promptText"
              data-testid="nimi-homebox-prompt"
              :placeholder="
                mode === 'catalog'
                  ? 'Sony WH-1000XM5 headphones bought 2026-03-10 for $349 at Best Buy, 2-year warranty, stored in Study Desk Drawer'
                  : 'Generate an insurance readiness summary and flag items missing purchase value or serial numbers'
              "
              rows="3"
              class="min-h-[84px] resize-y"
              :disabled="running || ocrRunning || saving"
              @keydown.ctrl.enter.prevent="runAssistant"
              @keydown.meta.enter.prevent="runAssistant"
            />
          </div>

          <!-- Example chips -->
          <div class="flex flex-wrap gap-1.5">
            <button
              v-for="example in activeExamples"
              :key="example"
              type="button"
              class="rounded-md border bg-muted/50 px-2.5 py-1 text-left text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-50"
              :disabled="running || ocrRunning || saving"
              @click="promptText = example"
            >
              {{ example }}
            </button>
          </div>

          <!-- Run / Stop actions -->
          <div class="flex items-center gap-2">
            <Button
              type="button"
              data-testid="nimi-homebox-run-btn"
              :disabled="running || ocrRunning || saving || (mode === 'catalog' && !promptText.trim())"
              @click="runAssistant"
            >
              {{
                running
                  ? "Running..."
                  : mode === "catalog"
                    ? "Parse Item Draft"
                    : "Generate Audit"
              }}
            </Button>

            <Button
              v-if="running || ocrRunning"
              type="button"
              variant="destructive"
              @click="cancelActiveRequest"
            >
              Stop
            </Button>
          </div>

          <!-- Error banner -->
          <div
            v-if="errorMessage"
            role="alert"
            class="flex items-start justify-between gap-2 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive"
          >
            <span>{{ errorMessage }}</span>
            <button
              type="button"
              class="shrink-0 text-xs underline"
              @click="errorMessage = ''"
            >
              Dismiss
            </button>
          </div>

          <!-- Streaming output -->
          <div
            v-if="outputText || running"
            data-testid="nimi-homebox-output"
            class="max-h-52 overflow-y-auto rounded-md border bg-muted/30 p-3 text-sm"
          >
            <div class="whitespace-pre-wrap leading-relaxed">{{ outputText || "Thinking..." }}</div>
          </div>

          <!-- Editable structured item draft -->
          <div
            v-if="mode === 'catalog' && editableDraft"
            class="flex flex-col gap-3 rounded-md border bg-card p-3.5"
          >
            <div class="flex items-center justify-between gap-2">
              <h3 class="text-sm font-semibold">Review Item Draft</h3>
              <span class="text-xs text-muted-foreground">AI draft for review before saving</span>
            </div>

            <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div class="flex flex-col gap-1 sm:col-span-2">
                <Label for="nimi-draft-name" class="text-xs">Item Name</Label>
                <Input
                  id="nimi-draft-name"
                  v-model="editableDraft.name"
                  :disabled="saving"
                  placeholder="Item name"
                />
              </div>

              <div class="flex flex-col gap-1">
                <Label for="nimi-draft-location" class="text-xs">Location</Label>
                <select
                  id="nimi-draft-location"
                  v-model="selectedLocationChoice"
                  :disabled="saving"
                  class="flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <option
                    v-if="editableDraft.suggestedNewLocationName"
                    :value="CREATE_LOCATION_CHOICE"
                  >
                    + Create new location: {{ editableDraft.suggestedNewLocationName }}
                  </option>
                  <option
                    v-for="loc in availableLocations"
                    :key="loc.id"
                    :value="loc.id"
                  >
                    {{ loc.name }}
                  </option>
                </select>
              </div>

              <div class="flex flex-col gap-1">
                <Label for="nimi-draft-qty" class="text-xs">Quantity</Label>
                <Input
                  id="nimi-draft-qty"
                  v-model.number="editableDraft.quantity"
                  type="number"
                  min="1"
                  step="1"
                  :disabled="saving"
                />
              </div>

              <div class="flex flex-col gap-1">
                <Label for="nimi-draft-manufacturer" class="text-xs">Manufacturer</Label>
                <Input
                  id="nimi-draft-manufacturer"
                  v-model="editableDraft.manufacturer"
                  :disabled="saving"
                  placeholder="e.g. Sony"
                />
              </div>

              <div class="flex flex-col gap-1">
                <Label for="nimi-draft-model" class="text-xs">Model Number</Label>
                <Input
                  id="nimi-draft-model"
                  v-model="editableDraft.modelNumber"
                  :disabled="saving"
                  placeholder="e.g. WH-1000XM5"
                />
              </div>

              <div class="flex flex-col gap-1">
                <Label for="nimi-draft-serial" class="text-xs">Serial Number</Label>
                <Input
                  id="nimi-draft-serial"
                  v-model="editableDraft.serialNumber"
                  :disabled="saving"
                  placeholder="Optional serial number"
                />
              </div>

              <div class="flex flex-col gap-1">
                <Label for="nimi-draft-price" class="text-xs">Purchase Price ({{ currencyCode }})</Label>
                <Input
                  id="nimi-draft-price"
                  v-model="editableDraft.purchasePriceText"
                  type="number"
                  min="0"
                  step="0.01"
                  :disabled="saving"
                  placeholder="0.00"
                />
              </div>

              <div class="flex flex-col gap-1">
                <Label for="nimi-draft-purchase-date" class="text-xs">Purchase Date</Label>
                <Input
                  id="nimi-draft-purchase-date"
                  v-model="editableDraft.purchaseDate"
                  type="date"
                  :disabled="saving"
                />
              </div>

              <div class="flex flex-col gap-1">
                <Label for="nimi-draft-purchase-from" class="text-xs">Purchased From</Label>
                <Input
                  id="nimi-draft-purchase-from"
                  v-model="editableDraft.purchaseFrom"
                  :disabled="saving"
                  placeholder="e.g. Best Buy"
                />
              </div>

              <div class="flex flex-col gap-1">
                <Label for="nimi-draft-warranty-expires" class="text-xs">Warranty Expires</Label>
                <Input
                  id="nimi-draft-warranty-expires"
                  v-model="editableDraft.warrantyExpires"
                  type="date"
                  :disabled="saving"
                />
              </div>

              <div class="flex flex-col gap-1">
                <Label for="nimi-draft-warranty-details" class="text-xs">Warranty Details</Label>
                <Input
                  id="nimi-draft-warranty-details"
                  v-model="editableDraft.warrantyDetails"
                  :disabled="saving"
                  placeholder="e.g. 2-year warranty"
                />
              </div>

              <div class="flex flex-col gap-1 sm:col-span-2">
                <Label for="nimi-draft-description" class="text-xs">Description</Label>
                <Textarea
                  id="nimi-draft-description"
                  v-model="editableDraft.description"
                  rows="2"
                  class="min-h-[60px]"
                  :disabled="saving"
                />
              </div>

              <div v-if="availableTags.length > 0" class="flex flex-col gap-1.5 sm:col-span-2">
                <span class="text-xs font-medium">Tags</span>
                <div class="flex flex-wrap gap-1.5">
                  <button
                    v-for="tag in availableTags"
                    :key="tag.id"
                    type="button"
                    class="rounded-full border px-2.5 py-0.5 text-xs transition-colors"
                    :class="
                      editableDraft.tagIds.includes(tag.id)
                        ? 'border-primary bg-primary text-primary-foreground'
                        : 'border-border bg-muted/40 text-muted-foreground hover:text-foreground'
                    "
                    :disabled="saving"
                    @click="toggleDraftTag(tag.id)"
                  >
                    {{ tag.name }}
                  </button>
                </div>
              </div>

              <div class="flex flex-wrap items-center gap-4 sm:col-span-2">
                <label class="inline-flex cursor-pointer items-center gap-2 text-xs">
                  <input
                    v-model="editableDraft.insured"
                    type="checkbox"
                    class="size-4 rounded border-input"
                    :disabled="saving"
                  />
                  <span>Insured</span>
                </label>

                <label class="inline-flex cursor-pointer items-center gap-2 text-xs">
                  <input
                    v-model="editableDraft.lifetimeWarranty"
                    type="checkbox"
                    class="size-4 rounded border-input"
                    :disabled="saving"
                  />
                  <span>Lifetime Warranty</span>
                </label>
              </div>
            </div>

            <!-- Staged attachments for review before saving -->
            <div v-if="stagedAttachments.length > 0" class="flex flex-col gap-2 rounded-md border bg-muted/20 p-2.5">
              <div class="flex items-center justify-between gap-2">
                <span class="text-xs font-semibold">Review Attachments ({{ stagedAttachments.length }})</span>
                <span class="text-xs text-muted-foreground">Uploaded only after you save</span>
              </div>
              <div
                v-for="att in stagedAttachments"
                :key="att.id"
                class="flex flex-wrap items-center justify-between gap-2 rounded border bg-background px-2.5 py-1.5 text-xs"
              >
                <label class="inline-flex cursor-pointer items-center gap-2">
                  <input
                    type="checkbox"
                    class="size-4 rounded border-input"
                    :checked="att.includeOnSave"
                    :disabled="saving"
                    @change="toggleStagedAttachment(att.id)"
                  />
                  <span class="font-medium">{{ att.filename }}</span>
                  <span class="text-muted-foreground">({{ formatAttachmentSize(att.sizeBytes) }})</span>
                </label>
                <div class="flex items-center gap-2">
                  <select
                    :aria-label="`Attachment type for ${att.filename}`"
                    :value="att.attachmentType"
                    :disabled="saving || !att.includeOnSave"
                    class="h-7 rounded border border-input bg-background px-2 text-xs"
                    @change="updateStagedAttachmentType(att.id, ($event.target as HTMLSelectElement).value)"
                  >
                    <option value="receipt">Receipt</option>
                    <option value="photo">Photo</option>
                    <option value="warranty">Warranty</option>
                    <option value="manual">Manual</option>
                    <option value="attachment">Attachment</option>
                  </select>
                  <button
                    type="button"
                    class="text-xs text-destructive underline disabled:opacity-50"
                    :disabled="saving"
                    @click="removeStagedAttachment(att.id)"
                  >
                    Remove
                  </button>
                </div>
              </div>
            </div>

            <!-- Potential duplicate warning & explicit resolution -->
            <div
              v-if="duplicateMatches.length > 0"
              role="status"
              data-testid="nimi-homebox-duplicate-warning"
              class="flex flex-col gap-2 rounded-md border border-amber-500/50 bg-amber-500/10 p-3 text-xs"
            >
              <div class="font-semibold">
                Potential duplicate found in inventory ({{ duplicateMatches.length }})
              </div>
              <ul class="list-disc space-y-0.5 pl-4">
                <li v-for="match in duplicateMatches" :key="match.itemId">
                  <span class="font-medium">{{ match.itemName }}</span>
                  <span v-if="match.locationName"> in {{ match.locationName }}</span>
                  <span v-if="match.modelNumber"> · Model {{ match.modelNumber }}</span>
                  <span v-if="match.serialNumber"> · S/N {{ match.serialNumber }}</span>
                  <span> ({{ formatDuplicateReason(match.matchReason) }})</span>
                </li>
              </ul>
              <div class="flex flex-wrap gap-3 pt-1">
                <label class="inline-flex cursor-pointer items-center gap-1.5">
                  <input
                    v-model="duplicateResolution"
                    type="radio"
                    name="nimi-duplicate-resolution"
                    value="update-existing"
                    :disabled="saving"
                  />
                  <span>Update existing item (deduplicate)</span>
                </label>
                <label class="inline-flex cursor-pointer items-center gap-1.5">
                  <input
                    v-model="duplicateResolution"
                    type="radio"
                    name="nimi-duplicate-resolution"
                    value="create-new"
                    :disabled="saving"
                  />
                  <span>Create separate new item</span>
                </label>
              </div>
            </div>

            <!-- Explicit OCR review confirmation boundary -->
            <label
              v-if="requiresOcrConfirmation"
              class="inline-flex cursor-pointer items-start gap-2 rounded-md border border-primary/40 bg-primary/5 p-2.5 text-xs"
            >
              <input
                v-model="ocrConfirmedByUser"
                type="checkbox"
                data-testid="nimi-ocr-confirm-checkbox"
                class="mt-0.5 size-4 rounded border-input"
                :disabled="saving"
              />
              <span>
                I have reviewed the OCR-extracted model number, location, and attachment(s) and confirm saving to
                inventory.
              </span>
            </label>

            <div class="flex justify-end pt-1">
              <Button
                type="button"
                data-testid="nimi-homebox-apply-btn"
                :disabled="!canApplyDraft"
                @click="applyDraftToInventory"
              >
                {{
                  saving
                    ? "Saving..."
                    : duplicateMatches.length > 0 && duplicateResolution === "update-existing"
                      ? "Update Existing Item"
                      : "Save to Inventory"
                }}
              </Button>
            </div>
          </div>
        </div>
      </div>

      <input
        ref="receiptInputRef"
        type="file"
        class="hidden"
        accept="image/png,image/jpeg,image/webp"
        @change="onReceiptFileSelected"
      />
    </div>
  </Teleport>
</template>

<script setup lang="ts">
  import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
  import { getNimiShell, waitForNimiShell } from "@nimiplatform/app-shell";
  import MdiAutoFix from "~icons/mdi/auto-fix";
  import MdiCameraOutline from "~icons/mdi/camera-outline";
  import MdiClose from "~icons/mdi/close";
  import { toast } from "@/components/ui/sonner";
  import { Button } from "@/components/ui/button";
  import { Input } from "@/components/ui/input";
  import { Label } from "@/components/ui/label";
  import { Textarea } from "@/components/ui/textarea";
  import { useLocationStore } from "~~/stores/locations";
  import { useTagStore } from "~/stores/tags";
  import { useEntityTypeStore } from "~~/stores/entityTypes";
  import { emitLocalServerEvent, ServerEvent } from "~/composables/use-server-events";
  import type { EntityUpdate } from "~~/lib/api/types/data-contracts";
  import type { AttachmentTypes } from "~~/lib/api/types/non-generated";
  import {
    commitReviewedInventoryDraft,
    findDuplicateInventoryItems,
    parseItemDraftFromOutput,
    runHomeboxCatalogerStream,
    runReceiptOrLabelOcr,
    stageDraftAttachment,
    type DuplicateMatchReason,
    type DuplicateResolutionChoice,
    type HomeboxAssistantMode,
    type InventoryContextSnapshot,
    type InventoryItemContext,
    type ParsedHomeboxItemDraft,
    type StagedAttachmentType,
    type StagedDraftAttachment,
  } from "~~/nimi/cataloger";
  import { createNimiShellLifecycleController } from "~~/nimi/shell-lifecycle";

  const CREATE_LOCATION_CHOICE = "__create_new__";

  interface EditableItemDraftState {
    name: string;
    description: string;
    quantity: number;
    suggestedNewLocationName: string;
    manufacturer: string;
    modelNumber: string;
    serialNumber: string;
    purchasePriceText: string;
    purchaseDate: string;
    purchaseFrom: string;
    warrantyExpires: string;
    warrantyDetails: string;
    lifetimeWarranty: boolean;
    insured: boolean;
    notes: string;
    tagIds: string[];
  }

  const props = defineProps<{
    open: boolean;
  }>();

  const emit = defineEmits<{
    (e: "update:open", value: boolean): void;
    (e: "applied", itemId: string): void;
  }>();

  const api = useUserApi();
  const locationStore = useLocationStore();
  const tagStore = useTagStore();
  const entityTypeStore = useEntityTypeStore();

  const mode = ref<HomeboxAssistantMode>("catalog");
  const promptText = ref("");
  const outputText = ref("");
  const errorMessage = ref("");
  const running = ref(false);
  const ocrRunning = ref(false);
  const saving = ref(false);
  const currencyCode = ref("USD");
  const editableDraft = ref<EditableItemDraftState | null>(null);
  const selectedLocationChoice = ref("");
  const receiptInputRef = ref<HTMLInputElement | null>(null);
  const stagedAttachments = ref<StagedDraftAttachment[]>([]);
  const requiresOcrConfirmation = ref(false);
  const ocrConfirmedByUser = ref(false);
  const existingInventoryItems = ref<InventoryItemContext[]>([]);
  const duplicateResolution = ref<DuplicateResolutionChoice>("update-existing");

  let activeAbortController: AbortController | null = null;
  let detachShellLifecycle: (() => void) | null = null;
  let unmounted = false;

  const shellLifecycle = createNimiShellLifecycleController({
    onCancelInFlight: () => {
      cancelActiveRequest();
    },
    onClearPrivateState: () => {
      // Clear Nimi-account-scoped transient AI outputs on signed-out / revoked while
      // leaving Homebox's local SQLite inventory completely untouched.
      cancelActiveRequest();
      outputText.value = "";
      errorMessage.value = "";
      editableDraft.value = null;
      stagedAttachments.value = [];
      requiresOcrConfirmation.value = false;
      ocrConfirmedByUser.value = false;
    },
  });

  const catalogExamples = [
    "Sony WH-1000XM5 headphones bought 2026-03-10 for $349 at Best Buy, 2-year warranty, stored in Study Desk Drawer",
    "Dyson V15 Detect vacuum purchased 2025-11-22 for $649 at Costco, serial DY-99218, insured, stored in Garage",
    "DeWalt 20V MAX cordless drill DCD791, $179 from Home Depot, 3-year warranty, Basement",
  ];

  const auditExamples = [
    "Generate an insurance readiness summary and flag items missing purchase value or serial numbers",
    "List upcoming warranty expirations and summarize insured vs uninsured value by room",
  ];

  const activeExamples = computed(() => (mode.value === "catalog" ? catalogExamples : auditExamples));
  const availableLocations = computed(() => locationStore.allLocations);
  const availableTags = computed(() => tagStore.tags);

  const resolvedSelectedLocationName = computed(() => {
    const draft = editableDraft.value;
    if (!draft) return "";
    if (selectedLocationChoice.value === CREATE_LOCATION_CHOICE) {
      return draft.suggestedNewLocationName.trim();
    }
    return availableLocations.value.find(loc => loc.id === selectedLocationChoice.value)?.name ?? "";
  });

  const duplicateMatches = computed(() => {
    const draft = editableDraft.value;
    if (!draft) return [];
    return findDuplicateInventoryItems(
      {
        name: draft.name,
        locationName: resolvedSelectedLocationName.value,
        modelNumber: draft.modelNumber,
        serialNumber: draft.serialNumber,
      },
      existingInventoryItems.value
    );
  });

  const canApplyDraft = computed(() => {
    const draft = editableDraft.value;
    if (!draft || saving.value) return false;
    if (!draft.name.trim()) return false;
    if (!selectedLocationChoice.value) return false;
    if (selectedLocationChoice.value === CREATE_LOCATION_CHOICE && !draft.suggestedNewLocationName.trim()) {
      return false;
    }
    if (requiresOcrConfirmation.value && !ocrConfirmedByUser.value) {
      return false;
    }
    return true;
  });

  function getTodayIso(): string {
    const now = new Date();
    const yyyy = now.getFullYear();
    const mm = String(now.getMonth() + 1).padStart(2, "0");
    const dd = String(now.getDate()).padStart(2, "0");
    return `${yyyy}-${mm}-${dd}`;
  }

  async function ensureMetadataLoaded(): Promise<void> {
    await Promise.all([
      locationStore.ensureLocationsFetched().catch(() => undefined),
      tagStore.ensureAllTagsFetched().catch(() => undefined),
      entityTypeStore.ensureFetched().catch(() => undefined),
      api.group
        .get()
        .then(res => {
          if (!res.error && res.data?.currency) {
            currencyCode.value = res.data.currency.toUpperCase();
          }
        })
        .catch(() => undefined),
    ]);
  }

  async function fetchExistingInventoryItems(maxDetailed = 40): Promise<{
    totalItems: number;
    totalValue: number;
    items: InventoryItemContext[];
  }> {
    let totalItems = 0;
    let totalValue = 0;
    const items: InventoryItemContext[] = [];
    try {
      const [statsRes, listRes] = await Promise.all([
        api.stats.group().catch(() => null),
        api.items.getAll({ page: 1, pageSize: 40, orderBy: "updatedAt", orderDirection: "desc" }).catch(() => null),
      ]);

      if (statsRes && !statsRes.error && statsRes.data) {
        totalItems = statsRes.data.totalItems ?? 0;
        totalValue = statsRes.data.totalItemPrice ?? 0;
      }

      const summaries = listRes && !listRes.error ? (listRes.data?.items ?? []) : [];
      if (totalItems === 0) {
        totalItems = listRes?.data?.total ?? summaries.length;
      }
      if (totalValue === 0) {
        totalValue = listRes?.data?.totalPrice ?? 0;
      }

      const detailedItems = await Promise.all(
        summaries.slice(0, maxDetailed).map(async summary => {
          const detailRes = await api.items.get(summary.id).catch(() => null);
          const detail = detailRes && !detailRes.error ? detailRes.data : null;
          const warrantyRaw = detail?.warrantyExpires ? String(detail.warrantyExpires) : "";
          const purchaseRaw = detail?.purchaseDate ? String(detail.purchaseDate) : "";
          return {
            id: summary.id,
            name: summary.name,
            locationName: detail?.location?.name || summary.location?.name || summary.parent?.name || "",
            quantity: summary.quantity ?? 1,
            purchasePrice: detail?.purchasePrice ?? summary.purchasePrice ?? 0,
            insured: detail?.insured ?? summary.insured ?? false,
            tags: (summary.tags ?? []).map(t => t.name),
            serialNumber: detail?.serialNumber || "",
            modelNumber: detail?.modelNumber || "",
            manufacturer: detail?.manufacturer || "",
            purchaseDate: purchaseRaw && !purchaseRaw.startsWith("0001-01-01") ? purchaseRaw.slice(0, 10) : "",
            purchaseFrom: detail?.purchaseFrom || "",
            warrantyExpires: warrantyRaw && !warrantyRaw.startsWith("0001-01-01") ? warrantyRaw.slice(0, 10) : "",
            lifetimeWarranty: detail?.lifetimeWarranty ?? false,
          } satisfies InventoryItemContext;
        })
      );
      items.push(...detailedItems);
      existingInventoryItems.value = detailedItems;
    } catch {
      // Keep snapshot grounded with available locations & tags even if item fetch fails.
    }

    return { totalItems, totalValue, items };
  }

  async function buildInventoryContextSnapshot(): Promise<InventoryContextSnapshot> {
    await ensureMetadataLoaded();

    const locations = locationStore.allLocations.map(loc => ({
      id: loc.id,
      name: loc.name,
      description: loc.description || "",
      itemCount: loc.itemCount ?? 0,
    }));

    const tags = tagStore.tags.map(tag => ({
      id: tag.id,
      name: tag.name,
    }));

    const { totalItems, totalValue, items } = await fetchExistingInventoryItems(mode.value === "audit" ? 20 : 40);

    return {
      currencyCode: currencyCode.value,
      todayIso: getTodayIso(),
      totalItems,
      totalValue,
      locations,
      tags,
      items,
    };
  }

  function applyParsedDraftToForm(draft: ParsedHomeboxItemDraft, fromOcr: boolean) {
    editableDraft.value = {
      name: draft.name,
      description: draft.description,
      quantity: Math.max(1, draft.quantity || 1),
      suggestedNewLocationName: draft.createNewLocation ? draft.locationName : "",
      manufacturer: draft.manufacturer,
      modelNumber: draft.modelNumber,
      serialNumber: draft.serialNumber,
      purchasePriceText: draft.purchasePrice !== null ? String(draft.purchasePrice) : "",
      purchaseDate: draft.purchaseDate,
      purchaseFrom: draft.purchaseFrom,
      warrantyExpires: draft.warrantyExpires,
      warrantyDetails: draft.warrantyDetails,
      lifetimeWarranty: draft.lifetimeWarranty,
      insured: draft.insured,
      notes: draft.notes,
      tagIds: [...draft.tagIds],
    };

    if (draft.createNewLocation && draft.locationName) {
      selectedLocationChoice.value = CREATE_LOCATION_CHOICE;
    } else if (draft.locationId) {
      selectedLocationChoice.value = draft.locationId;
    } else {
      selectedLocationChoice.value = availableLocations.value[0]?.id ?? "";
    }

    if (fromOcr || stagedAttachments.value.length > 0) {
      requiresOcrConfirmation.value = true;
      ocrConfirmedByUser.value = false;
    }
    duplicateResolution.value = "update-existing";
  }

  function toggleStagedAttachment(id: string) {
    stagedAttachments.value = stagedAttachments.value.map(att =>
      att.id === id ? { ...att, includeOnSave: !att.includeOnSave } : att
    );
  }

  function updateStagedAttachmentType(id: string, rawType: string) {
    const allowed: readonly StagedAttachmentType[] = ["receipt", "photo", "warranty", "manual", "attachment"];
    const nextType = allowed.includes(rawType as StagedAttachmentType)
      ? (rawType as StagedAttachmentType)
      : "receipt";
    stagedAttachments.value = stagedAttachments.value.map(att =>
      att.id === id ? { ...att, attachmentType: nextType } : att
    );
  }

  function removeStagedAttachment(id: string) {
    stagedAttachments.value = stagedAttachments.value.filter(att => att.id !== id);
  }

  function formatAttachmentSize(sizeBytes: number): string {
    if (sizeBytes < 1024) return `${sizeBytes} B`;
    if (sizeBytes < 1024 * 1024) return `${(sizeBytes / 1024).toFixed(1)} KB`;
    return `${(sizeBytes / (1024 * 1024)).toFixed(1)} MB`;
  }

  function formatDuplicateReason(reason: DuplicateMatchReason): string {
    if (reason === "serial-number") return "matching serial number";
    if (reason === "model-number") return "matching model number";
    return "matching name and location";
  }

  function toggleDraftTag(tagId: string) {
    if (!editableDraft.value) return;
    const current = editableDraft.value.tagIds;
    if (current.includes(tagId)) {
      editableDraft.value.tagIds = current.filter(id => id !== tagId);
    } else {
      editableDraft.value.tagIds = [...current, tagId];
    }
  }

  function cancelActiveRequest() {
    if (activeAbortController) {
      activeAbortController.abort();
      activeAbortController = null;
    }
    running.value = false;
    ocrRunning.value = false;
  }

  function closeDialog() {
    cancelActiveRequest();
    emit("update:open", false);
  }

  function handleBackdropClose() {
    if (running.value || ocrRunning.value || saving.value) return;
    closeDialog();
  }

  function onWindowKeydown(event: KeyboardEvent) {
    if (event.key === "Escape" && props.open && !running.value && !ocrRunning.value && !saving.value) {
      closeDialog();
    }
  }

  watch(
    () => props.open,
    opened => {
      if (opened) {
        errorMessage.value = "";
        void ensureMetadataLoaded();
      } else {
        cancelActiveRequest();
      }
    }
  );

  watch(mode, () => {
    errorMessage.value = "";
    if (mode.value === "audit") {
      editableDraft.value = null;
    }
  });

  async function runAssistant() {
    if (running.value || ocrRunning.value) return;
    const text = promptText.value.trim();
    if (mode.value === "catalog" && !text) return;

    errorMessage.value = "";
    outputText.value = "";
    editableDraft.value = null;
    running.value = true;

    const controller = new AbortController();
    activeAbortController = controller;

    try {
      const inventoryContext = await buildInventoryContextSnapshot();
      const result = await runHomeboxCatalogerStream({
        mode: mode.value,
        promptText: text,
        inventoryContext,
        signal: controller.signal,
        onDelta: accumulated => {
          outputText.value = accumulated;
        },
      });

      if (result.status === "connection-required" || result.status === "canceled") {
        // <nimi-shell> drawer handles connection/slot guidance cleanly without error toasts.
        return;
      }
      if (result.status === "failed") {
        errorMessage.value = result.message;
        return;
      }

      outputText.value = result.text;
      if (mode.value === "catalog" && result.draft) {
        applyParsedDraftToForm(result.draft, requiresOcrConfirmation.value);
      }
    } finally {
      if (activeAbortController === controller) {
        activeAbortController = null;
      }
      running.value = false;
    }
  }

  function openReceiptPicker() {
    receiptInputRef.value?.click();
  }

  async function onReceiptFileSelected(event: Event) {
    const input = event.target as HTMLInputElement | null;
    const file = input?.files?.[0];
    if (input) {
      input.value = "";
    }
    if (!file) return;

    const allowedMimes = new Set(["image/png", "image/jpeg", "image/webp"]);
    const mimeType = allowedMimes.has(file.type)
      ? (file.type as "image/png" | "image/jpeg" | "image/webp")
      : "image/jpeg";

    errorMessage.value = "";
    ocrRunning.value = true;
    const controller = new AbortController();
    activeAbortController = controller;

    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const result = await runReceiptOrLabelOcr({
        fileBytes: bytes,
        mimeType,
        signal: controller.signal,
      });

      if (result.status === "connection-required" || result.status === "canceled") {
        return;
      }
      if (result.status === "failed") {
        errorMessage.value = result.message;
        return;
      }

      // Stage receipt/label file locally for explicit user review before saving — never auto-commit.
      const stagedResult = stageDraftAttachment(stagedAttachments.value, {
        filename: file.name || "receipt-scan.png",
        mimeType,
        bytes,
        file,
        attachmentType: "receipt",
        includeOnSave: true,
      });
      stagedAttachments.value = stagedResult.attachments;
      requiresOcrConfirmation.value = true;
      ocrConfirmedByUser.value = false;

      promptText.value = result.text;
      const snapshot = await buildInventoryContextSnapshot();
      const ocrPreviewDraft = parseItemDraftFromOutput("", snapshot, result.text);
      if (ocrPreviewDraft) {
        applyParsedDraftToForm(ocrPreviewDraft, true);
      }

      toast.success(
        stagedResult.deduplicated
          ? "Receipt/label text extracted (identical image already staged). Review fields before saving."
          : "Receipt/label text extracted. Review model number, location, and attachment before saving."
      );
    } finally {
      if (activeAbortController === controller) {
        activeAbortController = null;
      }
      ocrRunning.value = false;
    }
  }

  async function applyDraftToInventory() {
    const draft = editableDraft.value;
    if (!draft || !canApplyDraft.value) return;

    saving.value = true;
    errorMessage.value = "";

    try {
      await ensureMetadataLoaded();

      const itemType = entityTypeStore.itemTypes[0];
      const locationType = entityTypeStore.locationTypes[0];
      if (!itemType?.id) {
        errorMessage.value = "Default Homebox Item entity type is unavailable.";
        return;
      }

      const parsedPrice = Number.parseFloat(draft.purchasePriceText);
      const purchasePrice = Number.isFinite(parsedPrice) && parsedPrice > 0 ? Math.round(parsedPrice * 100) / 100 : 0;

      const commitResult = await commitReviewedInventoryDraft(
        {
          name: draft.name,
          description: draft.description,
          quantity: Math.max(1, Number(draft.quantity) || 1),
          locationId: selectedLocationChoice.value === CREATE_LOCATION_CHOICE ? "" : selectedLocationChoice.value,
          suggestedNewLocationName: draft.suggestedNewLocationName,
          createNewLocation: selectedLocationChoice.value === CREATE_LOCATION_CHOICE,
          manufacturer: draft.manufacturer,
          modelNumber: draft.modelNumber,
          serialNumber: draft.serialNumber,
          purchasePrice,
          purchaseDate: draft.purchaseDate,
          purchaseFrom: draft.purchaseFrom,
          warrantyExpires: draft.warrantyExpires,
          warrantyDetails: draft.warrantyDetails,
          lifetimeWarranty: draft.lifetimeWarranty,
          insured: draft.insured,
          notes: draft.notes,
          tagIds: draft.tagIds,
          attachments: stagedAttachments.value,
          requiresOcrConfirmation: requiresOcrConfirmation.value,
          ocrConfirmedByUser: ocrConfirmedByUser.value,
          duplicateResolution: duplicateMatches.value.length > 0 ? duplicateResolution.value : undefined,
          targetExistingItemId: duplicateMatches.value[0]?.itemId,
        },
        {
          listLocations: async () => {
            await locationStore.refreshTree().catch(() => undefined);
            return locationStore.allLocations.map(loc => ({
              id: loc.id,
              name: loc.name,
              description: loc.description || "",
              itemCount: loc.itemCount ?? 0,
            }));
          },
          listExistingItems: async () => {
            const { items } = await fetchExistingInventoryItems(40);
            return items;
          },
          createLocation: async name => {
            if (!locationType?.id) {
              throw new Error("Default Homebox Location entity type is unavailable.");
            }
            const createdLoc = await api.items.createLocation({
              name,
              description: "",
              parentId: null,
              entityTypeId: locationType.id,
              quantity: 1,
              tagIds: [],
            });
            if (createdLoc.error || !createdLoc.data?.id) {
              throw new Error("Unable to create new location in Homebox.");
            }
            return { id: createdLoc.data.id, name: createdLoc.data.name };
          },
          createItem: async payload => {
            const createRes = await api.items.create({
              name: payload.name,
              description: payload.description,
              parentId: payload.parentId,
              entityTypeId: itemType.id,
              quantity: payload.quantity,
              manufacturer: payload.manufacturer,
              modelNumber: payload.modelNumber,
              tagIds: [...payload.tagIds],
            });
            if (createRes.error || !createRes.data?.id) {
              throw new Error("Unable to save item to Homebox inventory.");
            }
            return {
              id: createRes.data.id,
              raw: {
                ...createRes.data,
                entityTypeId: createRes.data.entityType?.id || itemType.id,
              } as Record<string, unknown>,
            };
          },
          getItem: async id => {
            const detailRes = await api.items.get(id);
            if (detailRes.error || !detailRes.data) {
              throw new Error("Unable to load existing Homebox item for deduplication update.");
            }
            const existingAttachments = Array.isArray(detailRes.data.attachments) ? detailRes.data.attachments : [];
            return {
              id: detailRes.data.id,
              raw: {
                ...detailRes.data,
                entityTypeId: detailRes.data.entityType?.id || itemType.id,
              } as Record<string, unknown>,
              existingAttachmentTitles: existingAttachments
                .map(att => att.title)
                .filter((title): title is string => typeof title === "string" && title.length > 0),
            };
          },
          updateItem: async (id, payload) => {
            const updateRes = await api.items.update(id, payload as unknown as EntityUpdate);
            if (updateRes.error) {
              toast.warning(`Item "${draft.name.trim()}" saved, but some warranty/purchase fields could not be updated.`);
            }
          },
          addAttachment: async (itemId, attachment) => {
            const blob =
              attachment.file ??
              (attachment.bytes
                ? new Blob([new Uint8Array(attachment.bytes)], { type: attachment.mimeType })
                : null);
            if (!blob) return;
            const uploadRes = await api.items.attachments.add(
              itemId,
              blob,
              attachment.filename,
              attachment.attachmentType as AttachmentTypes,
              false
            );
            if (uploadRes.error) {
              toast.warning(`Item saved, but attachment "${attachment.filename}" could not be uploaded.`);
            }
          },
        }
      );

      if (commitResult.status === "confirmation-required" || commitResult.status === "duplicate-resolution-required") {
        errorMessage.value = commitResult.message;
        return;
      }

      await Promise.all([
        locationStore.refreshChildren().catch(() => undefined),
        locationStore.refreshParents().catch(() => undefined),
        locationStore.refreshTree().catch(() => undefined),
        refreshNuxtData(["items", "statistics"]).catch(() => undefined),
      ]);
      emitLocalServerEvent(ServerEvent.EntityMutation);

      const actionLabel = commitResult.action === "updated-existing" ? "Updated existing" : "Saved";
      toast.success(`${actionLabel} "${draft.name.trim()}" in Homebox inventory.`);
      stagedAttachments.value = [];
      requiresOcrConfirmation.value = false;
      ocrConfirmedByUser.value = false;
      emit("applied", commitResult.itemId);
      closeDialog();
    } catch (error) {
      errorMessage.value = error instanceof Error ? error.message : "Unable to save item to Homebox inventory.";
    } finally {
      saving.value = false;
    }
  }

  onMounted(() => {
    window.addEventListener("keydown", onWindowKeydown);
    const existingShell = getNimiShell();
    if (existingShell) {
      detachShellLifecycle = shellLifecycle.attachToShell(existingShell);
    } else {
      void waitForNimiShell({ timeoutMs: 10_000 })
        .then(shell => {
          if (!unmounted && !detachShellLifecycle) {
            detachShellLifecycle = shellLifecycle.attachToShell(shell);
          }
        })
        .catch(() => undefined);
    }
  });

  onBeforeUnmount(() => {
    unmounted = true;
    window.removeEventListener("keydown", onWindowKeydown);
    detachShellLifecycle?.();
    detachShellLifecycle = null;
    cancelActiveRequest();
  });
</script>
