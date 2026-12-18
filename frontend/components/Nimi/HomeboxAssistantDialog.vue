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

            <div class="flex justify-end pt-1">
              <Button
                type="button"
                data-testid="nimi-homebox-apply-btn"
                :disabled="!canApplyDraft"
                @click="applyDraftToInventory"
              >
                {{ saving ? "Saving..." : "Save to Inventory" }}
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
  import {
    runHomeboxCatalogerStream,
    runReceiptOrLabelOcr,
    type HomeboxAssistantMode,
    type InventoryContextSnapshot,
    type InventoryItemContext,
  } from "~~/nimi/cataloger";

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

  let activeAbortController: AbortController | null = null;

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

  const canApplyDraft = computed(() => {
    const draft = editableDraft.value;
    if (!draft || saving.value) return false;
    if (!draft.name.trim()) return false;
    if (!selectedLocationChoice.value) return false;
    if (selectedLocationChoice.value === CREATE_LOCATION_CHOICE && !draft.suggestedNewLocationName.trim()) {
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

    let totalItems = 0;
    let totalValue = 0;
    const items: InventoryItemContext[] = [];

    if (mode.value === "audit") {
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
          summaries.slice(0, 20).map(async summary => {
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
      } catch {
        // Keep snapshot grounded with available locations & tags even if item fetch fails.
      }
    }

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
        editableDraft.value = {
          name: result.draft.name,
          description: result.draft.description,
          quantity: Math.max(1, result.draft.quantity || 1),
          suggestedNewLocationName: result.draft.createNewLocation ? result.draft.locationName : "",
          manufacturer: result.draft.manufacturer,
          modelNumber: result.draft.modelNumber,
          serialNumber: result.draft.serialNumber,
          purchasePriceText: result.draft.purchasePrice !== null ? String(result.draft.purchasePrice) : "",
          purchaseDate: result.draft.purchaseDate,
          purchaseFrom: result.draft.purchaseFrom,
          warrantyExpires: result.draft.warrantyExpires,
          warrantyDetails: result.draft.warrantyDetails,
          lifetimeWarranty: result.draft.lifetimeWarranty,
          insured: result.draft.insured,
          notes: result.draft.notes,
          tagIds: [...result.draft.tagIds],
        };

        if (result.draft.createNewLocation && result.draft.locationName) {
          selectedLocationChoice.value = CREATE_LOCATION_CHOICE;
        } else if (result.draft.locationId) {
          selectedLocationChoice.value = result.draft.locationId;
        } else {
          selectedLocationChoice.value = availableLocations.value[0]?.id ?? "";
        }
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

      promptText.value = result.text;
      toast.success("Receipt/label text extracted. Review and click Parse Item Draft.");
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

      let targetLocationId = selectedLocationChoice.value;
      if (targetLocationId === CREATE_LOCATION_CHOICE) {
        if (!locationType?.id) {
          errorMessage.value = "Default Homebox Location entity type is unavailable.";
          return;
        }
        const createdLoc = await api.items.createLocation({
          name: draft.suggestedNewLocationName.trim(),
          description: "",
          parentId: null,
          entityTypeId: locationType.id,
          quantity: 1,
          tagIds: [],
        });
        if (createdLoc.error || !createdLoc.data?.id) {
          errorMessage.value = "Unable to create new location in Homebox.";
          return;
        }
        targetLocationId = createdLoc.data.id;
      }

      const createRes = await api.items.create({
        name: draft.name.trim(),
        description: draft.description.trim(),
        parentId: targetLocationId,
        entityTypeId: itemType.id,
        quantity: Math.max(1, Number(draft.quantity) || 1),
        manufacturer: draft.manufacturer.trim() || null,
        modelNumber: draft.modelNumber.trim() || null,
        tagIds: draft.tagIds,
      });

      if (createRes.error || !createRes.data?.id) {
        errorMessage.value = "Unable to save item to Homebox inventory.";
        return;
      }

      const created = createRes.data;
      const parsedPrice = Number.parseFloat(draft.purchasePriceText);
      const purchasePrice = Number.isFinite(parsedPrice) && parsedPrice > 0 ? Math.round(parsedPrice * 100) / 100 : 0;

      const needsExtendedUpdate = Boolean(
        purchasePrice > 0
        || draft.purchaseDate.trim()
        || draft.purchaseFrom.trim()
        || draft.warrantyExpires.trim()
        || draft.warrantyDetails.trim()
        || draft.lifetimeWarranty
        || draft.serialNumber.trim()
        || draft.insured
        || draft.notes.trim()
      );

      if (needsExtendedUpdate) {
        const updatePayload: EntityUpdate = {
          ...created,
          name: draft.name.trim(),
          description: draft.description.trim(),
          quantity: Math.max(1, Number(draft.quantity) || 1),
          parentId: targetLocationId,
          locationId: null,
          entityTypeId: created.entityType?.id || itemType.id,
          tagIds: draft.tagIds,
          manufacturer: draft.manufacturer.trim(),
          modelNumber: draft.modelNumber.trim(),
          serialNumber: draft.serialNumber.trim(),
          purchasePrice,
          purchaseFrom: draft.purchaseFrom.trim(),
          purchaseDate: draft.purchaseDate.trim() || created.purchaseDate,
          warrantyExpires: draft.warrantyExpires.trim() || created.warrantyExpires,
          warrantyDetails: draft.warrantyDetails.trim(),
          lifetimeWarranty: draft.lifetimeWarranty,
          insured: draft.insured,
          notes: draft.notes.trim(),
          soldPrice: created.soldPrice ?? 0,
        };

        const updateRes = await api.items.update(created.id, updatePayload);
        if (updateRes.error) {
          toast.warning(`Item "${draft.name.trim()}" created, but some warranty/purchase fields could not be updated.`);
        }
      }

      await Promise.all([
        locationStore.refreshChildren().catch(() => undefined),
        locationStore.refreshParents().catch(() => undefined),
        locationStore.refreshTree().catch(() => undefined),
        refreshNuxtData(["items", "statistics"]).catch(() => undefined),
      ]);
      emitLocalServerEvent(ServerEvent.EntityMutation);

      toast.success(`Saved "${draft.name.trim()}" to Homebox inventory.`);
      emit("applied", created.id);
      closeDialog();
    } catch (error) {
      errorMessage.value = error instanceof Error ? error.message : "Unable to save item to Homebox inventory.";
    } finally {
      saving.value = false;
    }
  }

  onMounted(() => {
    window.addEventListener("keydown", onWindowKeydown);
  });

  onBeforeUnmount(() => {
    window.removeEventListener("keydown", onWindowKeydown);
    cancelActiveRequest();
  });
</script>
