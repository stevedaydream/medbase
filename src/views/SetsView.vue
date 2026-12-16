<script setup lang="ts">
import { ref, computed, watch, toRefs, nextTick } from "vue";
import { getDb, dbWrite } from "@/db";
import { touchTable, markDeletedById } from "@/composables/useTableSync";
import HospitalCode from "@/components/HospitalCode.vue";
import ItemFormModal from "@/components/ItemFormModal.vue";

// ── 型別 ────────────────────────────────────────────────────────
interface Physician { id: number; name: string; department: string | null; is_vs: number; }
export interface SetRow {
  id: number; name: string; surgery_type: string | null;
  physician_id: number | null; department_id: number | null; notes: string | null;
  phys_name?: string | null;
}
interface SetItem {
  id: number; set_id: number; hospital_code: string | null;
  quantity: number; is_optional: number; sort_order: number;
  price: number | null; notes: string | null;
  name_zh?: string | null; name_en?: string | null;  // joined from items
}
interface ItemSuggestion {
  hospital_code: string; name_zh: string | null; name_en: string | null; price: number | null; purpose: string | null;
}

// ── 狀態 ────────────────────────────────────────────────────────
const props = defineProps<{
  visible: boolean;
  allSets: (SetRow & { codes: Set<string> })[];
  activeSet: SetRow | null;
  allItems: ItemSuggestion[];
  reloadSets: () => Promise<void>;
  reloadItems: () => Promise<void>;
}>();
const emit = defineEmits<{ created: [id: number]; clear: [] }>();
const { activeSet, allItems } = toRefs(props);
const physicians = ref<Physician[]>([]);
const setItems = ref<SetItem[]>([]);
const editing = ref(false);
const busy = ref(false);
const loading = ref(false);
const detailError = ref("");
const detailList = ref<HTMLElement>();
const pendingRows = ref(new Set<number>());

// 新增/編輯套組
const showSetModal = ref(false);
const setModalMode = ref<"add"|"edit">("add");
const setForm = ref<Partial<SetRow>>({});

// 加入品項（可多選）：搜尋結果打勾後暫存在 picked，換關鍵字繼續找，最後一次加入
interface Picked { hospital_code: string; name: string; price: number | null; quantity: number; is_optional: number; notes: string }
const showAddItem   = ref(false);
const itemSearch    = ref("");
const picked        = ref<Picked[]>([]);
const inSet         = computed(() => new Set(setItems.value.map(si => si.hospital_code ?? "")));
const pickedCodes   = computed(() => new Set(picked.value.map(p => p.hospital_code)));
const suggestions   = computed(() => {
  const words = itemSearch.value.toLowerCase().trim().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  return allItems.value
    .filter(i => {
      const hay = `${i.hospital_code} ${i.name_zh ?? ""} ${i.name_en ?? ""} ${i.purpose ?? ""}`.toLowerCase();
      return words.every(w => hay.includes(w));
    })
    .slice(0, 50);
});

// 找不到時：開啟自費品項詳細新增，建好後自動勾選
const showItemForm  = ref(false);
const purposeOptions = computed(() => allItems.value.map(i => i.purpose ?? "").filter(Boolean));
const existingCodes = computed(() => new Set(allItems.value.map(i => i.hospital_code)));
const newItemDraft  = computed(() => {
  const q = itemSearch.value.trim();
  // 輸入像院內碼（英數、無空白）時預填院內碼，否則預填中文品名
  return /^[A-Za-z0-9-]+$/.test(q) ? { hospital_code: q.toUpperCase() } : { name_zh: q };
});

// 套組名稱 inline 編輯
const renamingSet  = ref(false);
const renameValue  = ref("");


async function saveRename() {
  if (!activeSet.value || !renamingSet.value) return;
  renamingSet.value = false;
  const newName = renameValue.value.trim();
  if (!newName || newName === activeSet.value.name) return;
  try {
    await dbWrite("UPDATE sets SET name=? WHERE id=?", [newName, activeSet.value.id]);
    await props.reloadSets();
    toast("套組名稱已更新");
    await touchTable("sets");
  } catch (e) { toast(`更新失敗：${(e as Error).message}`); }
}

// 刪除確認
const deleteTarget = ref<SetRow | null>(null);

// Toast
const toastMsg = ref("");
let toastTimer: ReturnType<typeof setTimeout> | undefined;
function toast(msg: string, ms = 2000) {
  clearTimeout(toastTimer);
  toastMsg.value = msg;
  toastTimer = setTimeout(() => toastMsg.value = "", ms);
}

async function loadPhysicians() {
  const db = await getDb();
  physicians.value = await db.select<Physician[]>(
    "SELECT id, name, department, is_vs FROM physicians ORDER BY department, name"
  );
}

let request = 0;
async function loadSetItems() {
  const id = ++request;
  const setId = activeSet.value?.id;
  if (setId == null) {
    setItems.value = [];
    loading.value = false;
    return;
  }
  loading.value = true;
  detailError.value = "";
  try {
    const db = await getDb();
    const rows = await db.select<SetItem[]>(`
      SELECT si.*, COALESCE(si.price, i.price) AS price, i.name_zh, i.name_en
      FROM set_items si LEFT JOIN items i ON si.hospital_code = i.hospital_code
      WHERE si.set_id = ? ORDER BY si.sort_order, si.id
    `, [setId]);
    if (request === id) setItems.value = rows;
  } catch (e) {
    if (request === id) detailError.value = (e as Error).message;
  } finally {
    if (request === id) loading.value = false;
  }
}

watch(() => props.visible, () => {
  editing.value = false;
  renamingSet.value = false;
});
watch(() => activeSet.value?.id, () => {
  editing.value = false;
  renamingSet.value = false;
  showAddItem.value = false;
  setItems.value = [];
  detailList.value?.scrollTo(0, 0);
});
watch([activeSet, allItems], loadSetItems, { immediate: true });

function setLabel(s: SetRow) {
  return [...new Set([s.phys_name || "未指定醫師", s.surgery_type, s.name].filter(Boolean))].join(" · ");
}

const quickItem = ref<ItemSuggestion | null>(null);
const targetId = ref<number | null>(null);
const quickTarget = computed(() => props.allSets.find(s => s.id === targetId.value));
const quickDialog = ref<HTMLDialogElement>();

async function quickAdd(item: ItemSuggestion) {
  quickItem.value = item;
  targetId.value = null;
  await nextTick();
  quickDialog.value?.showModal();
}

async function confirmQuickAdd() {
  const target = quickTarget.value;
  const item = quickItem.value;
  if (busy.value || !target || !item) return;
  busy.value = true;
  try {
    const count = await insertItems(target.id, [{
      hospital_code: item.hospital_code, quantity: 1, is_optional: 0, notes: "",
    }]);
    quickDialog.value?.close();
    toast(count ? "已加入「" + target.name + "」" : "此品項已在套組內");
  } catch (e) {
    quickDialog.value?.close();
    toast("加入失敗：" + (e as Error).message);
  } finally {
    busy.value = false;
  }
}

defineExpose({ quickAdd, openAddSet });

const setTotal = computed(() => {
  if (!setItems.value.length) return 0;
  return setItems.value.reduce((sum, si) => sum + (si.price ?? 0) * (si.is_optional ? 0 : (si.quantity ?? 1)), 0);
});

// ── 主治醫師兩段選擇：先科別、再醫師（VS 在前）────────────────────
const NO_DEPT = "（未填科別）";
const deptOf = (p: Physician) => p.department?.trim() || NO_DEPT;
const physDept = ref("");
const deptOptions = computed(() => {
  const counts = new Map<string, number>();
  for (const p of physicians.value) counts.set(deptOf(p), (counts.get(deptOf(p)) ?? 0) + 1);
  return [...counts.entries()]
    .sort((a, b) => (a[0] === NO_DEPT ? 1 : b[0] === NO_DEPT ? -1 : a[0].localeCompare(b[0], "zh-TW")))
    .map(([dept, n]) => ({ dept, n }));
});
const deptPhysicians = computed(() => physicians.value
  .filter(p => !physDept.value || deptOf(p) === physDept.value)
  .sort((a, b) => b.is_vs - a.is_vs || a.name.localeCompare(b.name, "zh-TW")));
function onDeptChange() {
  // 換科別後，原本選的醫師不在這一科就清掉
  const cur = physicians.value.find(p => p.id === setForm.value.physician_id);
  if (cur && physDept.value && deptOf(cur) !== physDept.value) { setForm.value.physician_id = null; updateSetName(); }
}

// ── CRUD：套組 ───────────────────────────────────────────────────
async function openAddSet() {
  try { await loadPhysicians(); } catch (e) { toast("無法讀取醫師：" + (e as Error).message); return; }
  setModalMode.value = "add";
  setForm.value = { physician_id: null, surgery_type: "", name: "", notes: "" };
  physDept.value = "";
  showSetModal.value = true;
}
async function openEditSet(s: SetRow) {
  try { await loadPhysicians(); } catch (e) { toast("無法讀取醫師：" + (e as Error).message); return; }
  setModalMode.value = "edit";
  setForm.value = { ...s };
  const cur = physicians.value.find(p => p.id === s.physician_id);
  physDept.value = cur ? deptOf(cur) : "";
  showSetModal.value = true;
}

// 當醫師或術式改變時自動產生建議名稱
function updateSetName() {
  const f = setForm.value;
  if (setModalMode.value === "add") {
    const doc = physicians.value.find(p => p.id === f.physician_id);
    const parts = [doc?.name, f.surgery_type].filter(Boolean);
    f.name = parts.join(" - ");
  }
}

async function saveSet() {
  const f = setForm.value;
  if (!f.name?.trim() || busy.value) return;
  busy.value = true;
  try {
    let createdId: number | undefined;
    if (setModalMode.value === "add") {
      const result = await dbWrite(
        "INSERT INTO sets (name, surgery_type, physician_id, department_id, notes) VALUES (?,?,?,?,?)",
        [f.name, f.surgery_type || null, f.physician_id || null, f.department_id || null, f.notes || null]
      );
      createdId = result.lastInsertId;
    } else {
      await dbWrite(
        "UPDATE sets SET name=?, surgery_type=?, physician_id=?, notes=? WHERE id=?",
        [f.name, f.surgery_type || null, f.physician_id || null, f.notes || null, f.id]
      );
    }
    showSetModal.value = false;
    await props.reloadSets();
    if (createdId != null) emit("created", createdId);
    toast(setModalMode.value === "add" ? "套組已新增" : "套組已更新");
    await touchTable("sets");
  } catch (e) { toast(`儲存失敗：${(e as Error).message}`); }
  finally { busy.value = false; }
}

// ── CRUD：套組品項 ───────────────────────────────────────────────
function openAddItem() {
  picked.value = [];
  itemSearch.value = "";
  showAddItem.value = true;
}

function togglePick(s: ItemSuggestion) {
  if (inSet.value.has(s.hospital_code)) return;
  if (pickedCodes.value.has(s.hospital_code)) {
    picked.value = picked.value.filter(p => p.hospital_code !== s.hospital_code);
  } else {
    picked.value.push({ hospital_code: s.hospital_code, name: s.name_zh || s.name_en || s.hospital_code, price: s.price, quantity: 1, is_optional: 0, notes: "" });
  }
}

/** 搜尋框按 Enter：勾選第一筆可加入的結果 */
function pickFirst() {
  const s = suggestions.value.find(x => !inSet.value.has(x.hospital_code) && !pickedCodes.value.has(x.hospital_code));
  if (s) { togglePick(s); itemSearch.value = ""; }
}

async function onNewItemSaved(code: string) {
  showItemForm.value = false;
  await props.reloadItems();
  await nextTick();
  const it = allItems.value.find(i => i.hospital_code === code);
  if (it && !pickedCodes.value.has(code)) togglePick(it);
  itemSearch.value = "";
  toast(`已新增自費品項 ${code} 並勾選`);
}

// 兩個入口共用單一寫入，防止重試時產生重複品項。
async function insertItems(setId: number, rows: Omit<Picked, "name" | "price">[]) {
  const values = rows.map(() => "(?,?,?,?)").join(",");
  const result = await dbWrite(`
    WITH pending(code, qty, optional, note) AS (VALUES ${values})
    INSERT INTO set_items (set_id, hospital_code, quantity, is_optional, sort_order, notes)
    SELECT s.id, p.code, p.qty, p.optional,
      COALESCE((SELECT MAX(sort_order) FROM set_items WHERE set_id=s.id), -1) + ROW_NUMBER() OVER (),
      p.note
    FROM pending p JOIN sets s ON s.id=?
    WHERE NOT EXISTS (SELECT 1 FROM set_items WHERE set_id=s.id AND hospital_code=p.code)
  `, [...rows.flatMap(p => [p.hospital_code, Math.max(1, p.quantity || 1), p.is_optional, p.notes.trim() || null]), setId]);
  await props.reloadSets();
  if (result.rowsAffected) await touchTable("sets");
  return result.rowsAffected;
}

async function addItems() {
  if (busy.value || !activeSet.value || !picked.value.length) return;
  busy.value = true;
  try {
    const count = await insertItems(activeSet.value.id, picked.value);
    showAddItem.value = false;
    picked.value = [];
    toast(`已加入 ${count} 個品項`);
  } catch (e) { toast(`新增失敗：${(e as Error).message}`); }
  finally { busy.value = false; }
}

async function updateRow(si: SetItem, action: "remove" | "optional" | number) {
  if (pendingRows.value.has(si.id)) return;
  pendingRows.value.add(si.id);
  try {
    if (action === "remove") {
      await dbWrite("DELETE FROM set_items WHERE id=?", [si.id]);
      await props.reloadSets();
      toast("品項已移除");
    } else if (action === "optional") {
      const optional = si.is_optional ? 0 : 1;
      await dbWrite("UPDATE set_items SET is_optional=? WHERE id=?", [optional, si.id]);
      si.is_optional = optional;
    } else {
      const qty = Math.max(1, (si.quantity ?? 1) + action);
      await dbWrite("UPDATE set_items SET quantity=? WHERE id=?", [qty, si.id]);
      si.quantity = qty;
    }
    await touchTable("sets");
  } catch (e) { toast(`更新失敗：${(e as Error).message}`); }
  finally { pendingRows.value.delete(si.id); }
}

async function doDelete() {
  const target = deleteTarget.value;
  if (!target || busy.value) return;
  busy.value = true;
  try {
    await markDeletedById("sets", target.id);
    await dbWrite("DELETE FROM set_items WHERE set_id=?", [target.id]);
    await dbWrite("DELETE FROM sets WHERE id=?", [target.id]);
    await props.reloadSets();
    await touchTable("sets");
    toast("套組已刪除");
  } catch (e) { toast(`刪除失敗：${(e as Error).message}`); }
  finally { deleteTarget.value = null; busy.value = false; }
}
</script>

<template>
  <div class="flex flex-col flex-1 min-h-0 bg-elevated rounded-xl border border-hairline overflow-hidden">
    <div v-if="!activeSet" class="m-auto text-center text-sm text-muted">
      <p>{{ allSets.length ? "沒有符合條件的套組" : "尚無品項套組" }}</p>
      <button v-if="allSets.length" @click="emit('clear')" class="text-accent cursor-pointer mt-3">清除搜尋與篩選</button>
      <button v-else @click="openAddSet" class="text-accent cursor-pointer mt-3">新增套組</button>
    </div>
    <template v-else>
      <div class="p-3 border-b border-hairline flex flex-wrap items-center gap-2 text-sm">
        <div class="flex-1 min-w-0 break-words">
          <p class="text-sm text-muted">{{ activeSet.phys_name || "未指定醫師" }}<span v-if="activeSet.surgery_type"> · {{ activeSet.surgery_type }}</span></p>
          <input v-if="renamingSet" v-model="renameValue" @keyup.enter="saveRename" @keyup.esc="renamingSet = false"
            @blur="saveRename" autofocus class="w-full border border-accent bg-surface rounded-lg p-2" />
          <h2 v-else class="text-lg font-bold" :class="{ 'cursor-pointer hover:text-accent': editing }"
            @click="editing && (renamingSet = true, renameValue = activeSet.name)">{{ activeSet.name }}</h2>
        </div>
        <button @click="editing = !editing" class="px-3 h-10 rounded-lg bg-accent text-white font-semibold cursor-pointer">
          {{ editing ? "完成編輯" : "編輯套組" }}
        </button>
      </div>
      <div v-if="editing || activeSet.notes" class="flex flex-wrap items-center gap-2 p-3">
        <span v-if="activeSet.notes" class="text-xs text-muted break-words">{{ activeSet.notes }}</span>
        <div v-if="editing" class="ml-auto flex gap-3 text-sm font-semibold">
          <button class="cursor-pointer text-accent" @click="openEditSet(activeSet)">修改資料</button>
          <button class="cursor-pointer text-accent" :disabled="loading || !!detailError" @click="openAddItem">＋ 加入品項</button>
          <button class="cursor-pointer text-danger" @click="deleteTarget = activeSet">刪除套組</button>
        </div>
      </div>
      <p v-if="detailError" class="p-4 text-danger">載入品項失敗，{{ detailError }}</p>
      <p v-else-if="loading" class="p-4 text-muted">讀取中…</p>
      <!-- 品項列表 -->
      <div v-else ref="detailList" class="set-table flex-1 overflow-auto custom-scrollbar">
        <table class="w-full text-sm border-collapse">
          <thead class="sticky top-0 bg-surface border-b border-hairline z-10">
            <tr class="text-fg-secondary text-xs whitespace-nowrap font-black">
              <th class="text-left px-3 py-3 font-bold">院內碼</th>
              <th class="text-left px-3 py-3 font-bold">品名</th>
              <th class="text-center px-2 py-3 font-bold w-28">數量</th>
              <th class="text-center px-2 py-3 font-bold w-20">PRN (按需)</th>
              <th class="text-right px-3 py-3 font-bold">自費單價</th>
              <th class="text-left px-3 py-3 font-bold">備註</th>
              <th v-if="editing" class="w-12 px-4 py-4"></th>
            </tr>
          </thead>
          <tbody>
            <tr v-if="setItems.length === 0">
              <td colspan="7" class="text-center text-muted py-16 italic font-bold">
                尚無品項，請在編輯模式加入品項
              </td>
            </tr>
            <tr
              v-for="si in setItems" :key="si.id"
              class="border-b border-hairline hover:bg-overlay/[0.01] transition-colors"
              :class="si.is_optional ? 'opacity-50' : ''"
            >
              <td class="px-3 py-3 whitespace-nowrap">
                <HospitalCode v-if="si.hospital_code" :code="si.hospital_code" @message="toast" />
                <span v-else class="text-muted">—</span>
              </td>
              <td class="min-w-32 px-3 py-3 text-fg font-bold leading-normal break-words">
                {{ si.name_zh || si.name_en || si.hospital_code || "—" }}
              </td>
              <td class="px-4 py-3">
                <div class="flex items-center justify-center gap-2">
                  <button v-if="editing" :disabled="pendingRows.has(si.id)" @click="updateRow(si, -1)"
                    class="w-5 h-5 rounded-lg border border-hairline bg-sunken text-fg-secondary hover:text-fg hover:bg-elevated transition-colors text-xs leading-none flex items-center justify-center cursor-pointer font-bold">−</button>
                  <span class="text-fg-secondary font-mono text-xs font-bold w-6 text-center">{{ si.quantity }}</span>
                  <button v-if="editing" :disabled="pendingRows.has(si.id)" @click="updateRow(si, +1)"
                    class="w-5 h-5 rounded-lg border border-hairline bg-sunken text-fg-secondary hover:text-fg hover:bg-elevated transition-colors text-xs leading-none flex items-center justify-center cursor-pointer font-bold">＋</button>
                </div>
              </td>
              <td class="px-4 py-3 text-center">
                <span v-if="!editing">{{ si.is_optional ? "PRN" : "必用" }}</span>
                <button v-else aria-label="切換 PRN" :disabled="pendingRows.has(si.id)" @click="updateRow(si, 'optional')"
                  class="w-10 h-5 rounded-full transition-all relative border border-hairline cursor-pointer"
                  :class="si.is_optional ? 'bg-warning/30 border-warning/40 shadow-inner' : 'bg-sunken'">
                  <span class="absolute top-0.5 w-3.5 h-3.5 rounded-full bg-fg-secondary transition-all shadow-md"
                    :class="si.is_optional ? 'right-0.5 bg-warning/15 shadow-warning/50' : 'left-0.5 bg-muted'"></span>
                </button>
              </td>
              <td class="px-3 py-3 text-right tabular-nums text-sm font-bold"
                :class="si.is_optional ? 'text-muted' : 'text-success'">
                {{ si.price != null ? `$${si.price.toLocaleString()}` : "—" }}
              </td>
              <td class="px-3 py-3 text-muted text-xs">{{ si.notes || "—" }}</td>
              <td v-if="editing" class="px-1 py-3 text-center">
                <button aria-label="移除品項" :disabled="pendingRows.has(si.id)" @click="updateRow(si, 'remove')" class="text-muted hover:text-danger transition-colors text-sm cursor-pointer shrink-0">×</button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <!-- 底部：小計 -->
      <div v-if="!loading && !detailError && setItems.length > 0"
        class="flex flex-wrap items-center justify-end gap-3 px-3 py-3 border-t border-hairline bg-sunken text-2xs font-bold font-mono text-muted shrink-0">
        <span>必用 {{ setItems.filter(i=>!i.is_optional).length }} 項</span>
        <span class="text-muted">PRN {{ setItems.filter(i=>i.is_optional).length }} 項（未計費）</span>
        <span class="text-xs text-success font-black tracking-wide bg-success/10 border border-success/20 px-3 py-1 rounded-lg">
          整組合計 ${{ setTotal.toLocaleString() }}
        </span>
      </div>
    </template>
  </div>

  <Teleport to="body">
    <dialog ref="quickDialog" class="m-auto rounded-xl p-5 bg-elevated text-fg w-[min(26rem,95vw)] backdrop:bg-black/40">
      <form v-if="quickItem" @submit.prevent="confirmQuickAdd" class="space-y-4">
        <h2 class="font-bold">加入套組</h2>
        <p>{{ quickItem.name_zh || quickItem.name_en }} · {{ quickItem.hospital_code }}</p>
        <select v-model="targetId" required aria-label="目標套組" class="w-full bg-surface border border-hairline rounded-lg p-2">
          <option :value="null" disabled>{{ allSets.length ? "選擇醫師與套組" : "請先在品項套組分頁新增套組" }}</option>
          <option v-for="s in allSets" :key="s.id" :value="s.id" :disabled="s.codes.has(quickItem.hospital_code)">
            {{ setLabel(s) }} {{ s.codes.has(quickItem.hospital_code) ? "（已加入）" : "" }}
          </option>
        </select>
        <p class="text-sm text-muted">加入 1 件必用品項，可在套組內調整數量及 PRN。</p>
        <div class="flex justify-end gap-3">
          <button type="button" @click="quickDialog?.close()" class="cursor-pointer">取消</button>
          <button :disabled="busy || !quickTarget || quickTarget.codes.has(quickItem.hospital_code)"
            class="px-3 py-2 rounded-lg bg-accent text-white cursor-pointer disabled:opacity-50">確認加入</button>
        </div>
      </form>
    </dialog>
  </Teleport>

  <!-- ════ Modal：新增/編輯套組 ════ -->
  <Teleport to="body">
    <div v-if="showSetModal"
      class="fixed inset-0 z-[9000] flex items-center justify-center p-4 bg-sunken/60 backdrop-blur-sm"
      @click.self="showSetModal = false">
      <div class="w-full max-w-md bg-surface border border-hairline shadow-2xl rounded-2xl overflow-hidden text-fg">
        <div class="flex items-center justify-between px-5 py-4 border-b border-hairline bg-sunken">
          <h3 class="text-xs font-black text-fg">{{ setModalMode === "add" ? "新增套組" : "編輯套組" }}</h3>
          <button @click="showSetModal = false" class="text-muted hover:text-fg text-xl leading-none cursor-pointer">×</button>
        </div>
        <div class="px-5 py-4 space-y-4">
          <!-- 醫師：先選科別，再選醫師 -->
          <div>
            <label class="text-xs font-black text-muted mb-1.5 block">主治醫師（先選科別）</label>
            <div class="grid grid-cols-[2fr_3fr] gap-2">
              <div class="relative">
                <select v-model="physDept" @change="onDeptChange"
                  class="w-full pl-3 pr-8 py-2 bg-sunken border border-hairline rounded-xl text-fg text-xs focus:outline-none focus:border-accent/50 font-bold appearance-none cursor-pointer">
                  <option value="">全部科別</option>
                  <option v-for="d in deptOptions" :key="d.dept" :value="d.dept">{{ d.dept }}（{{ d.n }}）</option>
                </select>
                <span class="absolute right-3 top-2.5 text-2xs text-muted pointer-events-none">▼</span>
              </div>
              <div class="relative">
                <select v-model="setForm.physician_id" @change="updateSetName"
                  class="w-full pl-3 pr-8 py-2 bg-sunken border border-hairline rounded-xl text-fg text-xs focus:outline-none focus:border-accent/50 font-bold appearance-none cursor-pointer">
                  <option :value="null">— 未指定醫師 —</option>
                  <optgroup v-if="deptPhysicians.some(p => p.is_vs)" label="VS 主治醫師">
                    <option v-for="p in deptPhysicians.filter(p => p.is_vs)" :key="p.id" :value="p.id">
                      {{ p.name }}{{ !physDept && p.department ? ` (${p.department})` : "" }}
                    </option>
                  </optgroup>
                  <optgroup v-if="deptPhysicians.some(p => !p.is_vs)" label="其他醫師">
                    <option v-for="p in deptPhysicians.filter(p => !p.is_vs)" :key="p.id" :value="p.id">
                      {{ p.name }}{{ !physDept && p.department ? ` (${p.department})` : "" }}
                    </option>
                  </optgroup>
                </select>
                <span class="absolute right-3 top-2.5 text-2xs text-muted pointer-events-none">▼</span>
              </div>
            </div>
          </div>
          <!-- 術式 -->
          <div>
            <label class="text-xs font-black text-muted mb-1.5 block">術式名稱</label>
            <input v-model="setForm.surgery_type" @input="updateSetName" placeholder="如 TKR / THR / 肩關節鏡…"
              class="w-full px-3.5 py-2 rounded-xl bg-sunken border border-hairline text-fg text-xs focus:outline-none focus:border-accent/50 font-bold" />
          </div>
          <!-- 套組名稱 -->
          <div>
            <label class="text-xs font-black text-muted mb-1.5 block">套組顯示名稱 *</label>
            <input v-model="setForm.name" placeholder="系統自動產生，或手動覆寫"
              class="w-full px-3.5 py-2 rounded-xl bg-sunken border border-hairline text-fg text-xs focus:outline-none focus:border-accent/50 font-bold" />
          </div>
          <!-- 備註 -->
          <div>
            <label class="text-xs font-black text-muted mb-1.5 block">備註說明</label>
            <input v-model="setForm.notes" placeholder="其他配製或備註"
              class="w-full px-3.5 py-2 rounded-xl bg-sunken border border-hairline text-fg text-xs focus:outline-none focus:border-accent/50 font-bold" />
          </div>
        </div>
        <div class="flex justify-end gap-2.5 px-5 py-4 border-t border-hairline bg-sunken shrink-0">
          <button @click="showSetModal = false" class="px-4 py-2 text-xs font-bold bg-elevated text-fg-secondary hover:text-fg hover:bg-raised rounded-xl transition-all cursor-pointer">取消</button>
          <button @click="saveSet" :disabled="!setForm.name?.trim()" class="px-5 py-2 text-xs font-black bg-accent hover:bg-accent border border-accent/30 text-white rounded-xl transition-all disabled:opacity-40 cursor-pointer">儲存套組</button>
        </div>
      </div>
    </div>
  </Teleport>

  <!-- ════ Modal：加入品項（可多選） ════ -->
  <Teleport to="body">
    <div v-if="showAddItem"
      class="fixed inset-0 z-[9000] flex items-center justify-center p-4 bg-sunken/60 backdrop-blur-sm"
      @click.self="showAddItem = false">
      <div class="w-full max-w-3xl h-[640px] max-h-[90vh] flex flex-col bg-surface border border-hairline shadow-2xl rounded-2xl overflow-hidden text-fg">
        <div class="flex items-center justify-between px-5 py-4 border-b border-hairline bg-sunken shrink-0">
          <div>
            <h3 class="text-xs font-black text-fg">加入品項到「{{ activeSet?.name }}」</h3>
            <p class="text-xs text-muted mt-0.5">搜尋後勾選，可換關鍵字繼續找；勾好的品項會留在右側，最後一次加入。</p>
          </div>
          <button @click="showAddItem = false" class="text-muted hover:text-fg text-xl leading-none cursor-pointer">×</button>
        </div>
        <div class="flex flex-1 min-h-0">
          <!-- 左：搜尋結果 -->
          <div class="flex-1 min-w-0 flex flex-col border-r border-hairline">
            <div class="p-3 border-b border-hairline shrink-0">
              <input v-model="itemSearch" @keydown.enter.prevent="pickFirst" autofocus
                placeholder="院內碼／中文／英文／用途（空白分隔多個關鍵字，Enter 勾選第一筆）"
                class="w-full px-3.5 py-2.5 rounded-xl bg-sunken border border-hairline text-fg text-xs focus:outline-none focus:border-accent/50 font-bold" />
            </div>
            <div class="flex-1 overflow-y-auto custom-scrollbar">
              <p v-if="!itemSearch.trim()" class="py-12 text-center text-xs text-muted">輸入關鍵字開始搜尋</p>
              <div v-else-if="!suggestions.length" class="py-12 text-center space-y-3">
                <p class="text-xs text-muted">找不到「{{ itemSearch.trim() }}」</p>
                <button @click="showItemForm = true"
                  class="px-4 py-2 rounded-xl bg-accent text-white text-xs font-bold hover:bg-accent-hover cursor-pointer">
                  ＋ 新增自費品項
                </button>
              </div>
              <template v-else>
                <div v-for="s in suggestions" :key="s.hospital_code"
                  class="flex items-center gap-3 px-4 py-2.5 border-b border-hairline select-none"
                  @click="togglePick(s)"
                  :class="inSet.has(s.hospital_code) ? 'bg-surface text-muted cursor-not-allowed' : 'hover:bg-overlay/5 cursor-pointer'">
                  <input type="checkbox" class="accent-accent w-4 h-4 shrink-0" :disabled="inSet.has(s.hospital_code)"
                    :checked="pickedCodes.has(s.hospital_code) || inSet.has(s.hospital_code)" @click.stop @change="togglePick(s)" :aria-label="s.name_zh || s.name_en || s.hospital_code" />
                  <HospitalCode :code="s.hospital_code" class="w-24 shrink-0 break-all" @message="toast" />
                  <span class="flex-1 min-w-0">
                    <span class="block text-xs text-fg font-bold truncate" :title="s.name_zh || s.name_en || undefined">{{ s.name_zh || s.name_en }}</span>
                    <span v-if="s.name_zh && s.name_en" class="block text-2xs text-muted truncate" :title="s.name_en">{{ s.name_en }}</span>
                  </span>
                  <span v-if="inSet.has(s.hospital_code)" class="text-xs text-muted shrink-0">已在套組</span>
                  <span v-else-if="s.purpose" class="text-2xs bg-accent/10 text-accent px-2 py-0.5 rounded-full shrink-0 max-w-24 truncate" :title="s.purpose">{{ s.purpose }}</span>
                  <span class="text-success font-mono text-xs shrink-0 font-bold w-16 text-right">{{ s.price ? `$${s.price.toLocaleString()}` : "" }}</span>
                </div>
                <div class="py-3 text-center">
                  <button @click="showItemForm = true" class="text-xs text-accent hover:underline cursor-pointer">找不到要的品項？＋ 新增自費品項</button>
                </div>
              </template>
            </div>
          </div>
          <!-- 右：已勾選暫存 -->
          <div class="w-80 shrink-0 flex flex-col bg-sunken">
            <div class="px-4 py-3 border-b border-hairline shrink-0 flex items-center justify-between">
              <span class="text-xs font-black text-fg">已勾選 {{ picked.length }} 項</span>
              <button v-if="picked.length" @click="picked = []" class="text-xs text-muted hover:text-danger cursor-pointer">全部取消</button>
            </div>
            <div class="flex-1 overflow-y-auto custom-scrollbar">
              <p v-if="!picked.length" class="py-12 text-center text-xs text-muted px-4">左側勾選的品項會暫存在這裡</p>
              <div v-for="p in picked" :key="p.hospital_code" class="px-4 py-2.5 border-b border-hairline space-y-1.5">
                <div class="flex items-start gap-2">
                  <span class="flex-1 min-w-0">
                    <span class="block text-xs font-bold text-fg truncate" :title="p.name">{{ p.name }}</span>
                    <HospitalCode :code="p.hospital_code" @message="toast" />
                  </span>
                  <button @click="picked = picked.filter(x => x.hospital_code !== p.hospital_code)" class="text-muted hover:text-danger cursor-pointer">×</button>
                </div>
                <div class="flex items-center gap-2">
                  <input v-model.number="p.quantity" type="number" min="1" title="數量"
                    class="w-14 px-2 py-1 rounded-lg bg-surface border border-hairline text-xs font-mono font-bold text-fg outline-none focus:border-accent/50" />
                  <label class="flex items-center gap-1 text-2xs text-fg-secondary cursor-pointer select-none">
                    <input type="checkbox" v-model="p.is_optional" :true-value="1" :false-value="0" class="accent-accent" />PRN
                  </label>
                  <input v-model="p.notes" placeholder="備註"
                    class="flex-1 min-w-0 px-2 py-1 rounded-lg bg-surface border border-hairline text-2xs text-fg outline-none focus:border-accent/50" />
                </div>
              </div>
            </div>
          </div>
        </div>
        <div class="flex justify-end gap-2.5 px-5 py-4 border-t border-hairline bg-sunken shrink-0">
          <button @click="showAddItem = false" class="px-4 py-2 text-xs font-bold bg-elevated text-fg-secondary hover:text-fg hover:bg-raised rounded-xl transition-all cursor-pointer">取消</button>
          <button @click="addItems" :disabled="!picked.length"
            class="px-5 py-2 text-xs font-black bg-accent hover:bg-accent border border-accent/30 text-white rounded-xl transition-all disabled:opacity-40 cursor-pointer">
            加入 {{ picked.length }} 項
          </button>
        </div>
      </div>
    </div>
  </Teleport>

  <ItemFormModal :open="showItemForm" mode="add" :item="newItemDraft" :purposes="purposeOptions" :existing-codes="existingCodes"
    @close="showItemForm = false" @saved="onNewItemSaved" />

  <!-- ════ 刪除確認 ════ -->
  <Teleport to="body">
    <div v-if="deleteTarget"
      class="fixed inset-0 z-[9000] flex items-center justify-center p-4 bg-sunken/60 backdrop-blur-sm">
      <div class="w-full max-w-sm bg-surface border border-hairline shadow-2xl p-6 rounded-2xl text-center text-fg">
        <div class="text-3xl mb-3">🗑️</div>
        <p class="text-sm font-bold mb-1">確認刪除「{{ deleteTarget.name }}」？</p>
        <p class="text-xs text-muted mb-5 leading-normal">套組內包含的所有自費品項清單關聯也會一併刪除（此動作無法復原）。</p>
        <div class="flex gap-3 justify-center">
          <button @click="deleteTarget = null"
            class="px-5 py-2 rounded-xl text-xs font-bold bg-elevated text-fg-secondary hover:text-fg hover:bg-raised border border-hairline cursor-pointer">取消</button>
          <button @click="doDelete"
            class="px-5 py-2 rounded-xl bg-danger hover:bg-danger border border-danger/30 text-white text-xs font-black cursor-pointer">確認刪除</button>
        </div>
      </div>
    </div>
  </Teleport>

  <!-- Toast -->
  <Teleport to="body">
    <Transition name="toast">
      <div v-if="toastMsg" role="status"
        class="fixed bottom-6 right-6 z-[9999] px-4 py-3 rounded-xl bg-surface border border-hairline text-fg text-xs font-bold shadow-2xl">
        {{ toastMsg }}
      </div>
    </Transition>
  </Teleport>
</template>

<style scoped>
.set-table { container-type: inline-size; }
.set-table td { overflow-wrap: anywhere; }
.set-table td:nth-child(5) { white-space: nowrap; }
@container (width < 40rem) {
  .set-table th, .set-table td { padding-inline: .35rem; width: auto; }
  .set-table td:nth-child(2) { min-width: 6rem; }
  .set-table td:nth-child(3) div { gap: .15rem; }
}

.toast-enter-active, .toast-leave-active { transition: all .2s ease; }
.toast-enter-from, .toast-leave-to { opacity: 0; transform: translateY(8px); }

/* Custom scrollbar */
.custom-scrollbar::-webkit-scrollbar {
  width: 4px;
  height: 4px;
}
.custom-scrollbar::-webkit-scrollbar-track {
  background: transparent;
}
.custom-scrollbar::-webkit-scrollbar-thumb {
  background: var(--color-raised);
  border-radius: 2px;
}
.custom-scrollbar::-webkit-scrollbar-thumb:hover {
  background: var(--color-muted);
}
</style>
