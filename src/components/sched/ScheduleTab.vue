<script setup lang="ts">
import { ref, computed, watch, onMounted, onUnmounted } from "vue";
import { useNow, useStorage } from "@vueuse/core";
import { useSchedStore, sortedYms, personById, snapshot } from "@/composables/useSchedStore";
import { prefillSwapCells, prefillSwapCandidates, prefillSwapCautions } from "@/shared/sched/ops";
import { useSchedSession, getMachineId } from "@/composables/useSchedSession";
import {
  beginScheduling, acquireLock, publishMonth, revertMonth, revertDeadline, beginPostEdit, endPostEdit, createSwap,
  exportMonth, republish, addPrefillSwap, reopenMonth, reopenLoss, LockedError, type ExportKind,
} from "@/composables/useSchedFlow";
import type { Layer, CellRef, EditReason } from "@/composables/useGridEditor";
import { RULE_LABELS, type Issue, type RuleCode } from "@/shared/sched/engine/validate";
import { prevYm, toYm } from "@/shared/sched/calendar";
import { uploadedScheduleDiffs } from "@/shared/sched/engine/prefill";
import { DEFAULT_GROUP } from "@/shared/sched/groups";
import SchedGrid from "./SchedGrid.vue";
import SidePanel from "./SidePanel.vue";
import DockableSidebar from "@/components/layout/DockableSidebar.vue";
import MonthSettings from "./MonthSettings.vue";
import SnapshotPanel from "./SnapshotPanel.vue";
import ExcelTemplatePanel from "./ExcelTemplatePanel.vue";
import TipBar from "@/tips/TipBar.vue";
import type { TipId } from "@/tips/catalog";
import type { SnapshotDoc } from "@/shared/sched/types";

const emit = defineEmits<{ toast: [msg: string] }>();
const store = useSchedStore();
const session = useSchedSession();
const isStaff = computed(() => session.role !== "employee");

const today = useNow({ interval: 60_000 });
const currentYm = computed(() => toYm(today.value.getFullYear(), today.value.getMonth() + 1));
const availableYms = computed(() => sortedYms());
const yms = computed(() => [...new Set([...availableYms.value, currentYm.value])].sort());
const ym = ref(currentYm.value);
watch(yms, list => { if (!list.includes(ym.value)) ym.value = currentYm.value; });
const month = computed(() => store.months[ym.value]);
const todayDay = computed(() => ym.value === currentYm.value ? today.value.getDate() : null);

const layer = ref<Layer>("sched");
/** 開放預班的月份：Excel 已上傳排班時，排班人員預設看 Excel 的排班（唯讀），可切回預班層 */
const openDefaultLayer = (): Layer => {
  const m = month.value;
  return isStaff.value && m?.roster.some(r => (m.schedule[r.personId] ?? []).some(v => !!v)) ? "sched" : "pre";
};
watch(ym, () => {
  layer.value = month.value?.status === "open" ? openDefaultLayer() : "sched";
  postEdit.value = false;
});
watch(() => month.value?.status, s => { if (s === "open") layer.value = openDefaultLayer(); else if (s) layer.value = "sched"; }, { immediate: true });

// ── 排班鎖 ────────────────────────────────────────────────────
const machine = ref("");
onMounted(async () => { machine.value = await getMachineId(); });
const lock = computed(() => store.locks[ym.value] ?? null);
const hasLock = computed(() => !!lock.value && lock.value.machine === machine.value);
const lockedByOther = computed(() => !!lock.value && lock.value.machine !== machine.value);
const postEdit = ref(false);

const busy = ref(false);
async function run(fn: () => Promise<unknown>, ok?: string) {
  busy.value = true;
  try {
    await fn();
    if (ok) emit("toast", ok);
  } catch (e) {
    if (e instanceof LockedError) lockConflict.value = e.holder.name;
    else emit("toast", (e as Error).message);
  } finally {
    busy.value = false;
  }
}
const lockConflict = ref("");
const takeLock = (force = false) => run(async () => { await acquireLock(ym.value, force); lockConflict.value = ""; }, "已取得排班鎖");

// ── 新手提示：依目前情境挑出適用的 ─────────────────────────────
const tipIds = computed<TipId[]>(() => {
  const m = month.value;
  if (!m) return [];
  if (!isStaff.value) return m.status === "open" ? ["sched-layers", "sched-grid"] : [];
  if (m.status === "open") {
    return ["sched-layers", "sched-grid", ...(m.prefilled === false ? [] : ["sched-prefill-swap"] as TipId[]), "sched-settings", "sched-start", "sched-undo"];
  }
  if (m.status === "scheduling") {
    return hasLock.value ? ["sched-grid", "sched-undo", "sched-issues", "sched-settings", "sched-publish"] : ["sched-lock"];
  }
  return ["sched-postedit"];
});

// ── 存檔點 ───────────────────────────────────────────────────
const showSnaps = ref(false);
const showTemplates = ref(false);
const restoreBlocked = computed(() => {
  const m = month.value;
  if (!m) return "";
  if (m.status === "published") return "已發布的班表不能還原存檔點；需要改動請用「修改已發布班表」";
  if (m.status === "scheduling" && !hasLock.value) return "排班中的月份要先取得排班鎖才能還原";
  return "";
});
function onRestore(snap: SnapshotDoc) {
  const r = grid.value?.restoreSnapshot(snap);
  if (!r) return;
  emit("toast", r.error || (r.n ? `已還原到「${snap.name}」，改動 ${r.n} 格；按「復原」可撤銷` : "沒有需要還原的格子"));
  if (!r.error) showSnaps.value = false;
}

// ── 開始排班 ─────────────────────────────────────────────────
const confirmForce = ref(false);
/** 預班有同日重複值班（R14）時，開始排班前先確認 */
const confirmDup = ref(false);
/** Excel「上傳雲端」已把排班寫進開放預班的月份：預設開始排班時沿用 */
const excelDiffs = computed(() => month.value ? uploadedScheduleDiffs(month.value, store.prebooks[ym.value]) : []);
const hasExcelSched = computed(() => month.value?.status === "open" && month.value.roster.some(r => (month.value!.schedule[r.personId] ?? []).some(v => !!v)));
const useExcelSched = ref(true);
const showExcelDiffs = ref(false);
watch(ym, () => { useExcelSched.value = true; showExcelDiffs.value = false; });
const pName = (id: string) => personById(id)?.name ?? id;
async function onStart(force = false, dupOk = false) {
  const keep = hasExcelSched.value && useExcelSched.value;
  if (!keep && !dupOk && dupIssues.value.length) { confirmDup.value = true; return; }
  confirmDup.value = false;
  busy.value = true;
  try {
    await beginScheduling(ym.value, force, keep);
    confirmForce.value = false;
    emit("toast", keep ? "已開始排班：沿用 Excel 上傳的排班" : "已開始排班：預班凍結並帶入排班層");
  } catch (e) {
    if (e instanceof LockedError) lockConflict.value = e.holder.name;
    else if ((e as Error).message === "上個月尚未發布") { confirmForce.value = true; startDupOk.value = dupOk; }
    else emit("toast", (e as Error).message);
  } finally {
    busy.value = false;
  }
}

// ── 發布／退回 ───────────────────────────────────────────────
const issues = ref<Issue[]>([]);
/** 同日值班重複：發布前一定要處理 */
const dupIssues = computed(() => issues.value.filter(i => i.rule === "R14"));
const startDupOk = ref(false);
const showPublish = ref(false);
const issueSummary = computed(() => {
  const c = new Map<RuleCode, number>();
  for (const i of issues.value) c.set(i.rule, (c.get(i.rule) ?? 0) + 1);
  return [...c.entries()].map(([r, n]) => `${RULE_LABELS[r]} ${n}`);
});
const doPublish = () => run(async () => {
  const r = await publishMonth(ym.value, issues.value.length);
  showPublish.value = false;
  emit("toast", r.sheet ? "已發布，手機可查看" : "已發布（未設定 GAS，手機看不到）");
});

const now = ref(Date.now());
const timer = setInterval(() => { now.value = Date.now(); }, 60_000);
onUnmounted(() => clearInterval(timer));
const revertLeft = computed(() => {
  const dl = month.value ? revertDeadline(month.value) : null;
  if (!dl || dl < now.value) return null;
  const h = Math.floor((dl - now.value) / 3600_000), m = Math.floor(((dl - now.value) % 3600_000) / 60_000);
  return `${h} 小時 ${m} 分`;
});
const doRevert = () => run(() => revertMonth(ym.value), "已退回排班中");
// 排班中 → 開放預班（ADR-020）：先確認會捨棄幾格
const reopenAsk = ref<number | null>(null);
watch(ym, () => { reopenAsk.value = null; });
const askReopen = () => { reopenAsk.value = reopenLoss(ym.value); };
const doReopen = () => run(async () => { await reopenMonth(ym.value); reopenAsk.value = null; }, "已退回開放預班，已通知全體");
const startPostEdit = (force = false) => run(async () => { await beginPostEdit(ym.value, force); lockConflict.value = ""; postEdit.value = true; }, "已進入修改模式：每次修改需填原因，存檔後自動推送手機");
const stopPostEdit = () => run(async () => { await endPostEdit(ym.value); postEdit.value = false; }, "已結束修改");

const pushToPhone = () => run(async () => {
  emit("toast", await republish(ym.value) ? "已推送到手機" : "推送失敗：請確認已設定 GAS 網址與網路");
});

// ── 發布後修改原因 ───────────────────────────────────────────
const reasonFor = ref(0);
const reasonText = ref("");
const reasonApproved = ref(false);
function closeReason(ok: boolean) {
  const r: EditReason | null = ok ? { text: reasonText.value, approved: reasonApproved.value } : null;
  if (ok && !reasonText.value.trim()) { emit("toast", "請填寫原因"); return; }
  grid.value?.confirmReason(r);
  reasonFor.value = 0;
  reasonText.value = "";
  reasonApproved.value = false;
}

// ── 換班 ─────────────────────────────────────────────────────
const swapCell = ref<CellRef | null>(null);
const swapWith = ref("");
const swapNote = ref("");
const code = (id: string, d: number) => month.value?.schedule[id]?.[d - 1] || "空白";
const swapCandidates = computed(() =>
  (month.value?.roster ?? []).filter(r => r.flags.active && r.personId !== swapCell.value?.personId));
const doSwap = () => run(async () => {
  if (!swapCell.value || !swapWith.value) return;
  await createSwap(ym.value, swapCell.value.day, swapCell.value.personId, swapWith.value, swapNote.value.trim());
  swapCell.value = null; swapWith.value = ""; swapNote.value = "";
}, "已建立換班");

// ── 預填換人 ─────────────────────────────────────────────────
const pSwap = ref<{ from: string; day: number; all: { day: number; code: string }[] } | null>(null);
const pSwapTo = ref("");
const pSwapNote = ref("");
/** 週末 N 連值預設兩天一起換；勾「只換這一天」時只換點選的那天 */
const pSwapOnlyOne = ref(false);
const pCells = computed(() => !pSwap.value ? [] : pSwapOnlyOne.value ? pSwap.value.all.filter(c => c.day === pSwap.value!.day) : pSwap.value.all);
function openPrefillSwap(c: CellRef) {
  const cells = prefillSwapCells(snapshot(), ym.value, c.personId, c.day);
  if (!cells.length) return;
  pSwap.value = { from: c.personId, day: c.day, all: cells };
  pSwapTo.value = ""; pSwapNote.value = ""; pSwapOnlyOne.value = false;
}
const pSwapCandidates = computed(() => pSwap.value && month.value && pCells.value.length
  ? prefillSwapCandidates(month.value, pCells.value[0].code, pSwap.value.from, store.shifts, pCells.value.map(c => c.day)) : []);
const cautionOf = (id: string) => {
  const c = pSwap.value ? prefillSwapCautions(snapshot(), ym.value, id, pCells.value) : [];
  return c.length ? `⚠ ${c.join("、")}` : "";
};
const preVal = (id: string, d: number) => store.prebooks[ym.value]?.cells[`${id}|${d}`]?.v || "空白";
// 改勾選後原本選的人可能不再是候選人
watch(pSwapCandidates, list => { if (pSwapTo.value && !list.includes(pSwapTo.value)) pSwapTo.value = ""; });
const doPrefillSwap = () => run(async () => {
  const p = pSwap.value;
  if (!p || !pSwapTo.value || !pCells.value.length) return;
  await addPrefillSwap(ym.value, p.from, pSwapTo.value, pCells.value, pSwapNote.value.trim());
  pSwap.value = null;
}, "已換人，並通知雙方");

// ── 匯出 ─────────────────────────────────────────────────────
const showExport = ref(false);
const doExport = (k: ExportKind) => { showExport.value = false; return run(async () => { const p = await exportMonth(ym.value, k); if (p) emit("toast", `已匯出：${p.split(/[\\/]/).pop()}`); }); };

// ── 其他 ─────────────────────────────────────────────────────
const showInactive = ref(false);
const showSettings = ref(false);
const focus = ref<CellRef | null>(null);
const grid = ref<InstanceType<typeof SchedGrid> | null>(null);
const side = ref<InstanceType<typeof SidePanel> | null>(null);
const sidePinned = useStorage("medbase-schedule-details-pinned", true);
const sideDock = ref<InstanceType<typeof DockableSidebar> | null>(null);
function showCellLog(cell: CellRef) {
  focus.value = cell;
  sideDock.value?.reveal();
  side.value?.showLog();
}
const STATUS = { open: "開放預班", scheduling: "排班中", published: "已發布" } as const;
const idx = computed(() => yms.value.indexOf(ym.value));
function step(d: number) { const n = yms.value[idx.value + d]; if (n) ym.value = n; }
function onGoto(c: CellRef) { focus.value = c; grid.value?.goTo(c); }
const lockTime = computed(() => lock.value ? new Date(lock.value.at).toLocaleString() : "");
</script>

<template>
  <div class="h-full flex flex-col overflow-hidden">
    <div class="flex items-center gap-2 px-3 py-2 border-b border-hairline text-xs flex-shrink-0 flex-wrap">
      <button class="px-1.5 text-muted hover:text-fg disabled:opacity-30" :disabled="idx <= 0" @click="step(-1)">◀</button>
      <select v-model="ym" class="sched-input font-semibold">
        <option v-for="y in yms" :key="y" :value="y">{{ y.slice(0, 4) }}/{{ y.slice(4) }}</option>
      </select>
      <button class="px-1.5 text-muted hover:text-fg disabled:opacity-30" :disabled="idx >= yms.length - 1" @click="step(1)">▶</button>
      <span v-if="month" class="px-2 py-0.5 rounded-full border"
        :class="month.status === 'open' ? 'border-accent text-accent' : month.status === 'scheduling' ? 'border-warning text-warning' : 'border-success text-success'">
        {{ STATUS[month.status] }}{{ postEdit ? "・修改中" : "" }}
      </span>

      <div v-if="month && (month.status !== 'open' || (hasExcelSched && isStaff))" class="flex border border-hairline rounded overflow-hidden ml-1">
        <button v-for="l in (['sched', 'pre'] as const)" :key="l" class="px-2.5 py-1"
          :class="layer === l ? 'bg-accent text-white' : 'text-muted hover:bg-elevated'" @click="layer = l">
          {{ month.status === "open" ? (l === "sched" ? "Excel 排班（唯讀）" : "預班層") : l === "sched" ? "排班層" : "預班層（凍結）" }}
        </button>
      </div>
      <label class="flex items-center gap-1 text-muted ml-1"><input v-model="showInactive" type="checkbox" />顯示非在職</label>

      <!-- 排班鎖狀態 -->
      <span v-if="isStaff && lock && hasLock" class="text-success">🔒 本機持有排班鎖</span>
      <span v-else-if="isStaff && lockedByOther" class="text-warning" :title="lockTime">🔒 {{ lock!.name }} 正在排班</span>

      <div class="ml-auto flex items-center gap-2">
        <div class="flex items-center rounded border border-hairline overflow-hidden">
          <button class="px-2.5 py-1 font-semibold text-fg hover:bg-elevated disabled:opacity-35 disabled:font-normal" :disabled="!grid?.canUndo"
            title="復原上一步（Ctrl+Z），最多 100 步" @click="grid?.undo()">↶ 復原<span v-if="grid?.undoCount" class="ml-1 text-muted font-normal">{{ grid.undoCount }}</span></button>
          <button class="px-2.5 py-1 font-semibold text-fg border-l border-hairline hover:bg-elevated disabled:opacity-35 disabled:font-normal" :disabled="!grid?.canRedo"
            title="重做（Ctrl+Y）" @click="grid?.redo()">↷ 重做<span v-if="grid?.redoCount" class="ml-1 text-muted font-normal">{{ grid.redoCount }}</span></button>
        </div>
        <button v-if="isStaff && month" class="px-2.5 py-1 border border-hairline rounded hover:bg-elevated" title="建立或還原整月快照" @click="showSnaps = true">💾 存檔點</button>
        <template v-if="isStaff && month">
          <div class="relative">
            <button class="px-2.5 py-1 border border-hairline rounded hover:bg-elevated" @click="showExport = !showExport">匯出 ▾</button>
            <div v-if="showExport" class="absolute right-0 top-8 z-40 w-56 bg-surface border border-hairline rounded-lg shadow-2xl py-1">
              <button class="w-full text-left px-3 py-1.5 hover:bg-elevated" @click="doExport('app')">班表 XLSX（含 8-4／春節明細）</button>
              <button v-if="store.group === DEFAULT_GROUP" class="w-full text-left px-3 py-1.5 hover:bg-elevated" @click="doExport('positional')">Excel 完整格式（過渡期貼回用）</button>
              <button v-if="store.group === DEFAULT_GROUP" class="w-full text-left px-3 py-1.5 hover:bg-elevated border-t border-hairline" @click="showExport = false; showTemplates = true">Excel 排班表範本（下載副本）…</button>
            </div>
          </div>
          <button class="px-2.5 py-1 border border-accent/50 text-accent font-semibold rounded hover:bg-accent/10"
            title="只影響這個月：人員與旗標、每日人力、輪序起點" @click="showSettings = true">⚙ {{ Number(ym.slice(4)) }} 月人員與人力</button>
          <button v-if="month.status === 'open'" class="px-3 py-1 bg-accent hover:bg-accent-hover text-white rounded disabled:opacity-40"
            :disabled="busy || month.prefilled === false" :title="month.prefilled === false ? '遠期月份尚未預填，進入近期後才能開始排班' : ''" @click="onStart()">開始排班</button>
          <template v-if="month.status === 'scheduling'">
            <button class="px-2.5 py-1 border border-hairline rounded hover:bg-elevated disabled:opacity-40" :disabled="busy"
              title="捨棄排班層，預班重新開放並通知全體" @click="askReopen">退回開放預班…</button>
            <button v-if="!hasLock" class="px-2.5 py-1 border border-warning/60 text-warning rounded disabled:opacity-40" :disabled="busy" @click="takeLock()">取得排班鎖</button>
            <button v-else class="px-3 py-1 bg-success hover:bg-success-hover text-white rounded disabled:opacity-40" :disabled="busy" @click="showPublish = true">發布…</button>
          </template>
          <template v-if="month.status === 'published'">
            <button v-if="revertLeft && !postEdit" class="px-2.5 py-1 border border-hairline rounded hover:bg-elevated disabled:opacity-40" :disabled="busy"
              :title="`發布後 ${store.rules.revertHours} 小時內可退回`" @click="doRevert">退回（剩 {{ revertLeft }}）</button>
            <button class="px-2.5 py-1 border border-hairline rounded hover:bg-elevated disabled:opacity-40" :disabled="busy"
              title="重新寫出手機看的班表（Schedule_YYYYMM）" @click="pushToPhone">推送到手機</button>
            <button v-if="!postEdit" class="px-2.5 py-1 border border-warning/60 text-warning rounded disabled:opacity-40" :disabled="busy" @click="startPostEdit()">修改已發布班表</button>
            <button v-else class="px-3 py-1 bg-accent text-white rounded disabled:opacity-40" :disabled="busy" @click="stopPostEdit">結束修改</button>
          </template>
        </template>
      </div>
    </div>

    <TipBar :ids="tipIds" class="mx-3 mt-2" />

    <div v-if="lockConflict" class="flex items-center gap-2 px-3 py-2 bg-warning/10 border-b border-warning/40 text-xs">
      <span class="text-warning">{{ lockConflict }} 正在這個月份排班。強制接手會讓對方的電腦無法再存檔，請先確認對方已離開。</span>
      <button class="px-2 py-1 border border-warning/60 rounded text-warning" @click="month?.status === 'published' ? startPostEdit(true) : takeLock(true)">強制接手</button>
      <button class="px-2 py-1 text-muted" @click="lockConflict = ''">取消</button>
    </div>
    <div v-if="hasExcelSched && isStaff" class="px-3 py-2 bg-accent/10 border-b border-accent/40 text-xs space-y-1">
      <div class="flex flex-wrap items-center gap-2">
        <span class="text-fg font-semibold">Excel 已上傳這個月的排班</span>
        <span class="text-fg-secondary">{{ excelDiffs.length ? `和預班（含系統預填）有 ${excelDiffs.length} 格不同；在「Excel 排班」檢視中以藍點標出` : "和預班相同" }}</span>
        <button v-if="excelDiffs.length" class="text-accent hover:underline" @click="showExcelDiffs = !showExcelDiffs">{{ showExcelDiffs ? "收起" : "看差異" }}</button>
        <label class="flex items-center gap-1 ml-auto cursor-pointer">
          <input v-model="useExcelSched" type="checkbox" />
          <span>開始排班時沿用 Excel 的排班（不勾＝用預班重建）</span>
        </label>
      </div>
      <div v-if="showExcelDiffs" class="grid grid-cols-2 md:grid-cols-4 gap-x-4 text-fg-secondary max-h-40 overflow-auto">
        <span v-for="d in excelDiffs" :key="d.personId + d.day">{{ Number(ym.slice(4)) }}/{{ d.day }} {{ pName(d.personId) }}：{{ d.pre || "空白" }} → <b class="text-fg">{{ d.sched || "空白" }}</b></span>
      </div>
    </div>
    <div v-if="confirmForce" class="flex items-center gap-2 px-3 py-2 bg-warning/10 border-b border-warning/40 text-xs">
      <span class="text-warning">{{ prevYm(ym) }} 尚未發布，配額餘數的交接依據（X）還沒定案。</span>
      <button class="px-2 py-1 border border-warning/60 rounded text-warning" @click="onStart(true, startDupOk)">強制以目前 X 暫時交接</button>
      <button class="px-2 py-1 text-muted" @click="confirmForce = false">取消</button>
    </div>
    <div v-if="confirmDup" class="px-3 py-2 bg-danger/10 border-b border-danger/40 text-xs space-y-1">
      <div class="text-danger font-semibold">預班有 {{ dupIssues.length }} 天值班重複（同一天 D 或 N 比需要的人多），開始排班會一起帶進排班表：</div>
      <div v-for="i in dupIssues" :key="i.day ?? 0" class="text-fg-secondary">・{{ i.message }}</div>
      <div class="flex items-center gap-2 pt-1">
        <button class="px-2 py-1 border border-danger/60 rounded text-danger disabled:opacity-40" :disabled="busy" @click="onStart(false, true)">仍要開始排班（之後在排班表處理）</button>
        <button class="px-2 py-1 text-muted" @click="confirmDup = false">先回去處理</button>
      </div>
    </div>
    <div v-if="reopenAsk !== null" class="flex items-center gap-2 px-3 py-2 bg-warning/10 border-b border-warning/40 text-xs">
      <span class="text-warning">退回開放預班會捨棄排班層{{ reopenAsk ? ` ${reopenAsk} 格修改` : "" }}與換班紀錄，預班重新開放並通知全體。</span>
      <button class="px-2 py-1 border border-warning/60 rounded text-warning disabled:opacity-40" :disabled="busy" @click="doReopen">確認退回</button>
      <button class="px-2 py-1 text-muted" @click="reopenAsk = null">取消</button>
    </div>

    <div v-if="!month" class="flex-1 flex items-center justify-center text-sm text-muted">
      {{ availableYms.length ? "當月尚無班表資料，可選擇其他月份" : "尚無班表資料，請從「Excel 匯入」匯入起點月份" }}
    </div>
    <!-- overflow-clip：收起的右側面板藏在右緣外，用 hidden 時「捲到今天」會連這層一起捲走、整張班表左移 -->
    <div v-else class="flex-1 min-h-0 min-w-0 flex overflow-clip">
      <div class="flex-1 overflow-hidden">
        <SchedGrid ref="grid" :ym="ym" :layer="layer" :show-inactive="showInactive" :has-lock="hasLock" :post-edit="postEdit" :today-day="todayDay"
          @toast="m => emit('toast', m)" @issues="v => (issues = v)" @focus="c => (focus = c)"
          @showlog="showCellLog" @needreason="n => (reasonFor = n)" @swap="c => (swapCell = c)" @prefillswap="openPrefillSwap" />
      </div>
      <DockableSidebar ref="sideDock" v-model="sidePinned" side="right" panel-id="schedule-side-panel"
        label="右側面板" v-slot="{ pinned, togglePin }">
        <SidePanel ref="side" class="w-80" :ym="ym" :issues="issues" :focus="focus"
          :pinned="pinned" @goto="onGoto" @toggle-pin="togglePin" />
      </DockableSidebar>
    </div>

    <MonthSettings v-if="showSettings && month" :ym="ym" @close="showSettings = false" @toast="m => emit('toast', m)" />

    <!-- 發布確認 -->
    <SnapshotPanel v-if="showSnaps && month" :ym="ym" :restore-blocked="restoreBlocked"
      @close="showSnaps = false" @toast="m => emit('toast', m)" @restore="onRestore" />
    <ExcelTemplatePanel v-if="showTemplates" @close="showTemplates = false" @toast="m => emit('toast', m)" />

    <div v-if="showPublish" class="fixed inset-0 z-50 flex items-center justify-center bg-sunken/60 backdrop-blur-sm text-xs">
      <div class="bg-surface border border-hairline rounded-xl shadow-2xl p-5 w-[28rem] space-y-3">
        <h3 class="text-sm font-semibold text-fg">發布 {{ ym }}</h3>
        <p class="text-fg-secondary">發布後配額與 X 定案、交給下個月交接，手機即可查看；{{ store.rules.revertHours }} 小時內可退回，之後只能加註記修改。</p>
        <div v-if="dupIssues.length" class="border border-danger/50 rounded p-2 bg-danger/5">
          <div class="text-danger font-semibold mb-1">有 {{ dupIssues.length }} 天值班重複，請先處理才能發布：</div>
          <div v-for="i in dupIssues" :key="i.day ?? 0" class="text-fg-secondary">・{{ i.message }}</div>
        </div>
        <div v-if="issues.length" class="border border-warning/50 rounded p-2 bg-warning/5">
          <div class="text-warning font-semibold mb-1">仍有 {{ issues.length }} 項檢核警告：</div>
          <div v-for="s in issueSummary" :key="s" class="text-fg-secondary">・{{ s }}</div>
        </div>
        <div v-else class="text-success">沒有檢核警告 ✓</div>
        <div class="flex justify-end gap-2">
          <button class="px-3 py-1.5 text-muted" @click="showPublish = false">取消</button>
          <button class="px-3 py-1.5 bg-success hover:bg-success-hover text-white rounded disabled:opacity-40" :disabled="busy || dupIssues.length > 0" @click="doPublish">
            {{ dupIssues.length ? "先處理值班重複" : issues.length ? "確認仍要發布" : "發布" }}
          </button>
        </div>
      </div>
    </div>

    <!-- 發布後修改原因 -->
    <div v-if="reasonFor" class="fixed inset-0 z-50 flex items-center justify-center bg-sunken/60 backdrop-blur-sm text-xs">
      <div class="bg-surface border border-hairline rounded-xl shadow-2xl p-5 w-[26rem] space-y-3">
        <h3 class="text-sm font-semibold text-fg">修改已發布班表（{{ reasonFor }} 格）</h3>
        <textarea v-model="reasonText" rows="3" placeholder="修改原因（必填），例如：病假由 OO 代班" class="sched-input w-full" />
        <label class="flex items-center gap-1.5 text-fg-secondary">
          <input v-model="reasonApproved" type="checkbox" />核准偏離：此人配額不符不再警告
        </label>
        <div class="flex justify-end gap-2">
          <button class="px-3 py-1.5 text-muted" @click="closeReason(false)">取消</button>
          <button class="px-3 py-1.5 bg-accent text-white rounded" @click="closeReason(true)">確定修改</button>
        </div>
      </div>
    </div>

    <!-- 預填換人 -->
    <div v-if="pSwap" class="fixed inset-0 z-50 flex items-center justify-center bg-sunken/60 backdrop-blur-sm text-xs">
      <div class="bg-surface border border-hairline rounded-xl shadow-2xl p-5 w-[28rem] space-y-3">
        <h3 class="text-sm font-semibold text-fg">系統預填換人：{{ pCells.map(c => `${Number(ym.slice(4))}/${c.day}`).join("、") }} {{ pSwap.all[0].code }}</h3>
        <p class="text-fg-secondary">
          原本由 {{ personById(pSwap.from)?.name }} 上，改由下列人員代上。輪序照原本計算，下一次仍輪到原本的下一位；
          開始排班時記入換班紀錄，但不改變任何人的配額、也不產生欠班。
          ⚠ 標示的注意事項不會阻擋，只記入換人紀錄。
        </p>
        <label v-if="pSwap.all.length > 1" class="flex items-start gap-2 p-2 rounded bg-sunken border border-hairline cursor-pointer">
          <input type="checkbox" v-model="pSwapOnlyOne" class="mt-0.5" />
          <span>
            <span class="text-fg font-medium">只換 {{ Number(ym.slice(4)) }}/{{ pSwap.day }} 這一天</span>
            <span class="block text-muted">週末 N 預設同一人連值兩天、一起換；勾選後另一天仍由 {{ personById(pSwap.from)?.name }} 上</span>
          </span>
        </label>
        <select v-model="pSwapTo" class="sched-input w-full">
          <option value="">選擇代班者…</option>
          <option v-for="id in pSwapCandidates" :key="id" :value="id">
            {{ personById(id)?.name }}（{{ pCells.map(c => preVal(id, c.day)).join("／") }}）{{ cautionOf(id) }}
          </option>
        </select>
        <input v-model="pSwapNote" placeholder="原因（選填，例如：長假）" class="sched-input w-full" />
        <div class="flex justify-end gap-2">
          <button class="px-3 py-1.5 text-muted" @click="pSwap = null">取消</button>
          <button class="px-3 py-1.5 bg-accent text-white rounded disabled:opacity-40" :disabled="!pSwapTo || busy" @click="doPrefillSwap">換人</button>
        </div>
      </div>
    </div>

    <!-- 換班 -->
    <div v-if="swapCell" class="fixed inset-0 z-50 flex items-center justify-center bg-sunken/60 backdrop-blur-sm text-xs">
      <div class="bg-surface border border-hairline rounded-xl shadow-2xl p-5 w-[26rem] space-y-3">
        <h3 class="text-sm font-semibold text-fg">建立換班：{{ Number(ym.slice(4)) }}/{{ swapCell.day }}</h3>
        <p class="text-fg-secondary">
          {{ personById(swapCell.personId)?.name }}（{{ code(swapCell.personId, swapCell.day) }}）與下列人員互換當天班別，
          兩人的配額目標會自動調整；跨月未抵銷的部分在發布時記為欠班。
        </p>
        <select v-model="swapWith" class="sched-input w-full">
          <option value="">選擇對象…</option>
          <option v-for="r in swapCandidates" :key="r.personId" :value="r.personId">
            {{ personById(r.personId)?.name }}（{{ code(r.personId, swapCell.day) }}）
          </option>
        </select>
        <input v-model="swapNote" placeholder="備註（選填）" class="sched-input w-full" />
        <div class="flex justify-end gap-2">
          <button class="px-3 py-1.5 text-muted" @click="swapCell = null">取消</button>
          <button class="px-3 py-1.5 bg-accent text-white rounded disabled:opacity-40" :disabled="!swapWith || busy" @click="doSwap">互換</button>
        </div>
      </div>
    </div>
  </div>
</template>
