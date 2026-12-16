<script setup lang="ts">
import UiIcon from "@/shared/UiIcon.vue";
import { onClickOutside } from "@vueuse/core";
import { ref, computed, onMounted, watch } from "vue";
import { useFocusFromRoute } from "@/composables/useFocusFromRoute";
import { getDb, dbWrite } from "@/db";
import { touchTable, markDeletedById, onTableSynced } from "@/composables/useTableSync";
import CloudSyncButtons from "@/components/CloudSyncButtons.vue";

interface Prescription {
  id: number; name: string; category: string;
  indication: string; orders: string; notes: string;
}
interface Form {
  name: string; category: string; indication: string;
  orders: string; notes: string;
}

const items    = ref<Prescription[]>([]);
const search   = ref("");
const selected = ref<Prescription | null>(null);
const showModal = ref(false);
const modalMode = ref<"add" | "edit">("add");
const form = ref<Form>({ name: "", category: "", indication: "", orders: "", notes: "" });
const showDeleteConfirm = ref(false);
const toastMsg  = ref("");
let toastTimer: ReturnType<typeof setTimeout> | null = null;
function toast(msg: string) {
  toastMsg.value = msg;
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toastMsg.value = ""; }, 2000);
}

onMounted(reload);

// 背景或其他頁面同步後重新載入，保留目前選取
async function onSynced() {
  const prevId = selected.value?.id;
  await reload();
  selected.value = items.value.find(m => m.id === prevId) ?? null;
}
onTableSynced("prescriptions", onSynced);

// 全域搜尋點結果：?focus=prescriptions:<id> 直接選中
useFocusFromRoute("prescriptions", () => items.value, m => m.id, m => { search.value = ""; selected.value = m; });

async function reload() {
  const db = await getDb();
  items.value = await db.select<Prescription[]>(
    "SELECT * FROM prescriptions ORDER BY category, name"
  );
}

const filtered = computed(() => {
  const q = search.value.toLowerCase();
  if (!q) return items.value;
  return items.value.filter((m) =>
    m.name.toLowerCase().includes(q) ||
    (m.category ?? "").toLowerCase().includes(q) ||
    (m.indication ?? "").toLowerCase().includes(q)
  );
});

function parseSteps(s: string | null): string[] {
  try { return JSON.parse(s ?? "[]") ?? []; } catch { return []; }
}

const actions = ref<HTMLDetailsElement>();
function closeActions() {
  if (actions.value) actions.value.open = false;
}
onClickOutside(actions, closeActions);
watch(selected, closeActions);
watch([filtered, selected], ([matches, current]) => {
  if (current && !matches.some(item => item.id === current.id)) selected.value = null;
});

async function copySteps() {
  if (!selected.value) return;
  try {
    await navigator.clipboard.writeText(parseSteps(selected.value.orders).join("\n"));
    toast("已複製步驟");
  } catch {
    toast("複製失敗，請手動選取步驟");
  }
}

function openAdd() {
  modalMode.value = "add";
  form.value = { name: "", category: "", indication: "", orders: "", notes: "" };
  showModal.value = true;
}

function openEdit() {
  if (!selected.value) return;
  modalMode.value = "edit";
  form.value = {
    name:       selected.value.name ?? "",
    category:   selected.value.category ?? "",
    indication: selected.value.indication ?? "",
    orders:     parseSteps(selected.value.orders).join("\n"),
    notes:      selected.value.notes ?? "",
  };
  showModal.value = true;
}

async function save() {
  const stepsJson = JSON.stringify(
    form.value.orders.split("\n").map((s) => s.trim()).filter(Boolean)
  );
  if (modalMode.value === "add") {
    await dbWrite(
      "INSERT INTO prescriptions (name, category, indication, orders, notes) VALUES (?,?,?,?,?)",
      [form.value.name, form.value.category, form.value.indication, stepsJson, form.value.notes]
    );
  } else {
    await dbWrite(
      "UPDATE prescriptions SET name=?, category=?, indication=?, orders=?, notes=? WHERE id=?",
      [form.value.name, form.value.category, form.value.indication, stepsJson, form.value.notes, selected.value!.id]
    );
  }
  showModal.value = false;
  const prevId = selected.value?.id;
  await reload();
  selected.value = items.value.find((m) => m.id === prevId) ?? null;
  await touchTable("prescriptions");
}

async function deleteSelected() {
  if (!selected.value) return;
  await markDeletedById("prescriptions", selected.value.id);
  await dbWrite("DELETE FROM prescriptions WHERE id=?", [selected.value.id]);
  selected.value = null;
  showDeleteConfirm.value = false;
  await reload();
  await touchTable("prescriptions");
}

const stepCount = computed(() =>
  form.value.orders.split("\n").filter((s) => s.trim()).length
);
</script>

<template>
  <div class="sets-workspace">

    <!-- ── 左側列表 ─────────────────────────────── -->
    <div class="sets-list">
      <!-- Search & Add -->
      <div class="flex gap-2 mb-3 shrink-0">
        <div class="relative flex-1 min-w-0">
          <UiIcon name="search" class="absolute left-2 top-2.5 text-muted pointer-events-none" />
          <input v-model="search" type="search" aria-label="搜尋處方" placeholder="搜尋名稱、分類…"
            class="w-full pl-8 pr-1" />
        </div>
        <button @click="openAdd"
          title="新增藥物配製參考">＋新增</button>
      </div>
      <div class="flex flex-wrap items-center justify-between gap-1 mb-2">
        <p class="text-muted text-xs">{{ filtered.length }} 筆資料</p>
        <CloudSyncButtons table="prescriptions" @synced="onSynced" @message="toast" />
      </div>

      <!-- List Container -->
      <div class="flex-1 overflow-y-auto divide-y divide-hairline custom-scrollbar">
        <div v-if="filtered.length === 0" class="text-muted text-xs text-center py-10 italic">無資料</div>
        <button v-for="m in filtered" :key="m.id" :data-focus-id="`prescriptions:${m.id}`" @click="selected = m"
          class="w-full text-left px-3 py-3 transition-all cursor-pointer"
          :class="selected?.id === m.id
            ? 'bg-accent/10 rounded-lg text-accent shadow-[inset_3px_0_var(--color-accent)]'
            : 'text-fg hover:bg-surface'">
          <div class="font-semibold text-base break-words">{{ m.name }}</div>
          <div class="flex items-center gap-1.5 mt-1.5">
            <span class="text-xs text-muted">{{ m.category }}</span>
            <span v-if="m.indication" class="text-xs text-muted truncate flex-1 font-medium">{{ m.indication }}</span>
          </div>
        </button>
      </div>
    </div>

    <!-- ── 右側詳情 ─────────────────────────────── -->
    <div class="flex-1 p-5 overflow-y-auto flex flex-col min-w-0 custom-scrollbar">
      <div v-if="!selected" class="flex flex-col items-center justify-center h-full gap-3 text-muted text-xs font-bold italic py-16">
        <UiIcon name="memo" class="size-9 text-accent" />
        <span>請從左側選擇處方，或按「＋新增」</span>
        <span class="text-xs text-center text-muted max-w-xs mt-1 leading-relaxed not-italic">收錄升壓劑泡法、特殊稀釋步驟、抗生素劑量注意事項等</span>
      </div>

      <div v-else class="space-y-6">
        <!-- Detail Header -->
        <div class="flex items-start flex-wrap gap-3 justify-between pb-5 border-b border-hairline">
          <div class="min-w-[min(100%,10rem)] flex-1">
            <h2 class="text-2xl font-bold text-fg break-words">{{ selected.name }}</h2>
            <div class="flex items-center gap-2 mt-2 flex-wrap">
              <span v-if="selected.category"
                class="text-sm text-muted">
                {{ selected.category }}
              </span>
              <span v-if="selected.indication" class="text-muted text-sm break-words font-medium">
                {{ selected.indication }}
              </span>
            </div>
          </div>
          <div class="flex flex-wrap gap-2 text-sm font-semibold">
            <button @click="copySteps" :disabled="!parseSteps(selected.orders).length"
              class="h-10 px-3 rounded-lg bg-accent text-white hover:bg-accent-hover disabled:opacity-50 cursor-pointer">複製步驟</button>
            <button @click="openEdit" class="h-10 px-3 rounded-lg border border-hairline hover:bg-raised cursor-pointer">編輯</button>
            <details ref="actions" class="relative" @keydown.esc="closeActions">
              <summary aria-label="更多操作" class="flex items-center h-10 px-3 rounded-lg border border-hairline hover:bg-raised cursor-pointer"><UiIcon name="more" /></summary>
              <button @click="closeActions(); showDeleteConfirm = true"
                class="absolute right-0 top-full mt-1 z-10 w-28 py-2 rounded-lg bg-elevated border border-hairline shadow-md text-danger cursor-pointer">刪除</button>
            </details>
          </div>
        </div>

        <!-- 配製步驟 -->
        <div class="text-fg">
          <p class="text-base font-bold mb-4">
            配製與給藥步驟 <span class="float-right text-sm text-muted font-normal">共 {{ parseSteps(selected.orders).length }} 步</span>
          </p>
          <ol class="space-y-0">
            <li v-for="(o, i) in parseSteps(selected.orders)" :key="i"
              class="flex items-start gap-3.5 text-fg text-base leading-relaxed relative pb-5 last:pb-0 before:absolute before:left-4 before:top-8 before:bottom-0 before:border-l before:border-accent/30 last:before:hidden">
              <span class="shrink-0 size-8 rounded-full bg-accent/10 text-accent text-sm flex items-center justify-center font-bold">
                {{ i + 1 }}
              </span>
              <span class="mt-0.5 leading-relaxed flex-1 min-w-0 break-words select-all">{{ o }}</span>
            </li>
            <li v-if="parseSteps(selected.orders).length === 0"
              class="text-muted text-xs text-center py-8 italic font-bold">
              尚無步驟，點「✏️ 編輯」新增
            </li>
          </ol>
        </div>

        <!-- 注意事項 -->
        <div v-if="selected.notes" class="p-4 rounded-xl bg-danger/5 border border-danger/20">
          <p class="text-danger text-base font-bold mb-2 flex items-center gap-1.5">
            <UiIcon name="alert" /> 注意事項
          </p>
          <p class="text-danger text-sm break-words leading-relaxed whitespace-pre-line font-medium pl-1">{{ selected.notes }}</p>
        </div>
      </div>
    </div>

    <!-- ── Modal ──────────────────────────────────── -->
    <Teleport to="body">
      <div v-if="showModal"
        class="fixed inset-0 z-[9000] flex items-center justify-center p-4 bg-sunken/60 backdrop-blur-sm"
        @click.self="showModal = false">
        <div class="w-full max-w-lg bg-surface border border-hairline shadow-2xl rounded-2xl flex flex-col max-h-[90vh] overflow-hidden text-fg">
          <div class="flex items-center justify-between px-5 py-4 border-b border-hairline bg-sunken shrink-0">
            <h3 class="text-xs font-black text-fg">
              {{ modalMode === "add" ? "新增藥物配製參考" : "編輯藥物配製參考" }}
            </h3>
            <button @click="showModal = false" class="text-muted hover:text-fg text-xl leading-none transition-colors cursor-pointer">×</button>
          </div>
          <div class="overflow-y-auto px-5 py-4 space-y-4 flex-1 custom-scrollbar">
            <div>
              <label class="text-muted text-xs font-black block mb-1.5">藥物 / 處方名稱 <span class="text-danger">*</span></label>
              <input v-model="form.name"
                class="w-full px-3.5 py-2 text-xs rounded-xl bg-sunken border border-hairline text-fg focus:outline-none focus:border-warning/50 font-bold"
                placeholder="如：Dopamine、FOY、Ceftriaxone" />
            </div>
            <div class="grid grid-cols-2 gap-4">
              <div>
                <label class="text-muted text-xs font-black block mb-1.5">分類</label>
                <input v-model="form.category"
                  class="w-full px-3.5 py-2 text-xs rounded-xl bg-sunken border border-hairline text-fg focus:outline-none focus:border-warning/50 font-bold"
                  placeholder="如：升壓劑、抗生素、消化科" />
              </div>
              <div>
                <label class="text-muted text-xs font-black block mb-1.5">濃度 / 規格</label>
                <input v-model="form.indication"
                  class="w-full px-3.5 py-2 text-xs rounded-xl bg-sunken border border-hairline text-fg focus:outline-none focus:border-warning/50 font-mono font-bold"
                  placeholder="如：200mg in 250mL NS" />
              </div>
            </div>
            <div>
              <label class="text-muted text-xs font-black flex items-center justify-between mb-1.5">
                <span>配製 &amp; 給藥步驟（每行一步）</span>
                <span class="text-muted font-bold">{{ stepCount }} 步</span>
              </label>
              <textarea v-model="form.orders" rows="8"
                placeholder="取 200mg Dopamine HCl&#10;加入 250mL NS → 800mcg/mL&#10;以 5mcg/kg/min 起始，每 5min 上調 2.5mcg/kg/min&#10;最高劑量 20mcg/kg/min"
                class="w-full px-3.5 py-2.5 rounded-xl bg-sunken border border-hairline text-fg text-xs font-mono focus:outline-none focus:border-warning/50 resize-none custom-scrollbar leading-relaxed" />
            </div>
            <div>
              <label class="text-danger/80 text-xs font-black block mb-1.5">⚠️ 注意事項 / 警語</label>
              <textarea v-model="form.notes" rows="3"
                placeholder="如：腎功能不全需減量；避免與 alkaline solution 混用"
                class="w-full px-3.5 py-2.5 rounded-xl bg-sunken border border-danger/30 text-fg text-xs focus:outline-none focus:border-danger resize-none leading-relaxed" />
            </div>
          </div>
          <div class="flex justify-end gap-2.5 px-5 py-4 border-t border-hairline bg-sunken shrink-0">
            <button @click="showModal = false"
              class="px-4 py-2 text-xs font-bold bg-elevated text-fg-secondary hover:text-fg hover:bg-raised rounded-xl transition-all cursor-pointer">取消</button>
            <button @click="save" :disabled="!form.name.trim()"
              class="px-5 py-2 text-xs font-black bg-warning hover:bg-warning border border-warning/30 text-white rounded-xl transition-all disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer">
              儲存
            </button>
          </div>
        </div>
      </div>
    </Teleport>

    <!-- ── 刪除確認 ───────────────────────────────── -->
    <Teleport to="body">
      <div v-if="showDeleteConfirm"
        class="fixed inset-0 z-[9000] flex items-center justify-center p-4 bg-sunken/60 backdrop-blur-sm"
        @click.self="showDeleteConfirm = false">
        <div class="bg-surface border border-hairline rounded-2xl shadow-2xl p-6 w-full max-w-sm text-center text-fg">
          <div class="text-3xl mb-3">🗑️</div>
          <p class="text-sm font-bold mb-1">確認刪除配製參考？</p>
          <p class="text-xs text-muted mb-5 leading-normal">確定刪除「{{ selected?.name }}」？此操作將無法復原。</p>
          <div class="flex justify-center gap-3">
            <button @click="showDeleteConfirm = false"
              class="px-4 py-2 rounded-xl text-xs font-bold bg-elevated text-fg-secondary hover:text-fg hover:bg-raised border border-hairline cursor-pointer">取消</button>
            <button @click="deleteSelected"
              class="px-4 py-2 rounded-xl text-xs font-black bg-danger hover:bg-danger text-white border border-danger/30 cursor-pointer">確定刪除</button>
          </div>
        </div>
      </div>
    </Teleport>

    <!-- Toast -->
    <Teleport to="body">
      <Transition name="toast">
        <div v-if="toastMsg" class="fixed bottom-6 left-1/2 -translate-x-1/2 px-4 py-2.5 bg-surface border border-hairline text-fg text-xs font-bold rounded-xl shadow-2xl z-[9999] pointer-events-none">
          {{ toastMsg }}
        </div>
      </Transition>
    </Teleport>

  </div>
</template>

<style scoped>
.toast-enter-active, .toast-leave-active { transition: opacity .25s, transform .25s; }
.toast-enter-from, .toast-leave-to { opacity: 0; transform: translateX(-50%) translateY(8px); }

/* Custom scrollbar */
.custom-scrollbar::-webkit-scrollbar {
  width: 4px;
  height: 4px;
}
.custom-scrollbar::-webkit-scrollbar-track {
  background: transparent;
}
.custom-scrollbar::-webkit-scrollbar-thumb {
  background: rgba(255, 255, 255, 0.05);
  border-radius: 2px;
}
.custom-scrollbar::-webkit-scrollbar-thumb:hover {
  background: rgba(255, 255, 255, 0.1);
}
</style>
