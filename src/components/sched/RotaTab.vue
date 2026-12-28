<script setup lang="ts">
import { ref, computed, watch } from "vue";
import { openUrl } from "@tauri-apps/plugin-opener";
import {
  useSchedStore, saveGlobal, recompute, sortedYms, personById, firstOpenYm, appendLog, actorName, groupPeople, createFirstMonth,
} from "@/composables/useSchedStore";
import { ymOfDate, WEEKDAY_LABEL, dowOfDate, addDays, cnyDutyRanges, inCnyRange } from "@/shared/sched/calendar";
import type { Duty84Entry, CnyDoc, CnySwap, NoticeItem } from "@/shared/sched/types";
import { cnyOrderIds } from "@/shared/sched/engine/rotation";
import { parseCnyOrderText, addCnyNewcomer, moveCny, removeCny as removeFromCny, nextCnyYear, addCnySwap, removeCnySwap, cnySwapActive, cnySwapNotices, type CnySwapCell } from "@/shared/sched/cnyOrder";
import { notice } from "@/shared/sched/ops";
import { syncCnyToSchedule } from "@/composables/useSchedFlow";
import {
  planHolidayImport, applyHolidayImport, earliestDate, TW_CALENDAR_URL, HOSPITAL_LEAVE_URL, type HolidayImportPlan, type TwCalDay,
} from "@/shared/sched/holidayImport";
import QuotaPreview from "./QuotaPreview.vue";
import SubTabs from "./SubTabs.vue";

/** isSuper：國定假日、春節、8-4 為全院共用，只有 super 可以修改（ADR-025） */
const props = defineProps<{ isSuper: boolean }>();
const emit = defineEmits<{ toast: [msg: string] }>();
const store = useSchedStore();
const busy = ref(false);
const selYm = ref<string | null>(null);

const STATUS_LABEL = { open: "開放預班", scheduling: "排班中", published: "已發布" } as const;

// ── 子標籤：四個區塊分開顯示；國定假日與春節依年度切換（左右箭頭）
type Section = "months" | "holidays" | "cny" | "duty84";
const SECTIONS: { key: Section; label: string; yearly: boolean }[] = [
  { key: "months",   label: "配額標記",    yearly: false },
  { key: "holidays", label: "國定假日與抽籤", yearly: true },
  { key: "cny",      label: "春節輪值",    yearly: true },
  { key: "duty84",   label: "8-4 輪值",   yearly: false },
];
const section = ref<Section>("months");
const sectionYearly = computed(() => SECTIONS.find(x => x.key === section.value)!.yearly);

const THIS_YEAR = String(new Date().getFullYear());
const year = ref(THIS_YEAR);
/** 可切換的年度範圍：資料最早一年（或今年）～ 資料最晚一年與明年取大者（明年用來匯入下一年度） */
const yearBounds = computed(() => {
  const ys = [THIS_YEAR, String(Number(THIS_YEAR) + 1),
    ...Object.keys(store.holidays.days).map(d => d.slice(0, 4)),
    ...store.holidays.cny.map(r => r.from.slice(0, 4))].map(Number);
  return { min: Math.min(...ys), max: Math.max(...ys) };
});
function shiftYear(n: number) {
  const y = Number(year.value) + n;
  if (y >= yearBounds.value.min && y <= yearBounds.value.max) year.value = String(y);
}

const people = computed(() => [...store.people].sort((a, b) => a.order - b.order));
/** 國定假日抽籤候選：該日期月份的排班名單（在職）；月份未建立時用最近月份，都沒有時用本群組人員 */
function dutyCandidates(date: string) {
  const ym = ymOfDate(date);
  const yms = sortedYms();
  const src = store.months[ym] ?? store.months[yms.filter(y => y <= ym).pop() ?? yms[yms.length - 1]];
  const ids = new Set(src?.roster.filter(r => r.flags.active).map(r => r.personId) ?? []);
  const cur = store.holidayDuty[date.slice(0, 4)]?.[date];
  for (const id of [cur?.D, cur?.N]) if (id) ids.add(id);
  if (!ids.size) return groupPeople().filter(p => p.active).sort((a, b) => a.order - b.order);
  return people.value.filter(p => ids.has(p.id));
}
const name = (id: string | null | undefined) => personById(id)?.name ?? "—";
const wd = (date: string) => WEEKDAY_LABEL[dowOfDate(date)];

/** shared：改的是全院共用資料（假日、春節、8-4），一併重算其他群組 */
async function run(fromYm: string | null, reason: string, shared = true, after?: () => Promise<string[]>) {
  busy.value = true;
  try {
    await appendLog("global", "輪值設定", reason, actorName());
    const r = await recompute(fromYm, reason, { allGroups: shared });
    const parts = ["已重新計算預填"];
    if (r.notices) parts.push(`覆蓋 ${r.notices} 筆預班（已寫入通知）`);
    if (r.warnings.length) parts.push(`${r.warnings.length} 則提示`);
    if (after) parts.push(...await after());
    emit("toast", parts.join("，"));
  } catch (e) {
    emit("toast", `重算失敗：${(e as Error).message}`);
  } finally {
    busy.value = false;
  }
}

async function firstMonth() {
  busy.value = true;
  try {
    await createFirstMonth();
    emit("toast", "已建立月份並預填");
  } catch (e) {
    emit("toast", `建立失敗：${(e as Error).message}`);
  } finally {
    busy.value = false;
  }
}

// ── 國定假日 ─────────────────────────────────────────────────
const newHolDate = ref("");
const newHolName = ref("");
const holidaysOfYear = computed(() =>
  Object.entries(store.holidays.days).filter(([d]) => d.startsWith(year.value)).sort(([a], [b]) => a.localeCompare(b)),
);
async function addHoliday() {
  if (!newHolDate.value) return;
  store.holidays.days[newHolDate.value] = newHolName.value || "國定假日";
  await saveGlobal("holidays");
  await run(ymOfDate(newHolDate.value), `新增國定假日 ${newHolDate.value}`);
  newHolDate.value = ""; newHolName.value = "";
}
async function removeHoliday(d: string) {
  delete store.holidays.days[d];
  await saveGlobal("holidays");
  await run(ymOfDate(d), `移除國定假日 ${d}`);
}

// ── 從政府辦公日曆匯入（選到的年度，含下一年度）────────────────
const importPlan = ref<HolidayImportPlan | null>(null);
const importCny = ref(true);
const importCnyFrom = ref(""), importCnyTo = ref("");
const importing = ref(false);
async function fetchHolidayPlan() {
  importing.value = true;
  try {
    const res = await fetch(TW_CALENDAR_URL(year.value));
    if (res.status === 404) throw new Error(`政府尚未公布 ${year.value} 年辦公日曆`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const plan = planHolidayImport(store.holidays, year.value, await res.json() as TwCalDay[]);
    if (!plan.days.length && !plan.workdays.length && !plan.cny) {
      emit("toast", `${year.value} 年的國定假日都已在清單中（${plan.existing} 天）`);
      return;
    }
    importPlan.value = plan;
    // 已過的春節（例如今年稍早）預設不勾，避免回頭改已排好的月份
    importCny.value = !!plan.cny && plan.cny.from >= new Date().toISOString().slice(0, 10);
    importCnyFrom.value = plan.cny?.from ?? "";
    importCnyTo.value = plan.cny?.to ?? "";
  } catch (e) {
    emit("toast", `取得國定假日失敗：${(e as Error).message}`);
  } finally {
    importing.value = false;
  }
}
async function confirmHolidayImport() {
  const plan = importPlan.value;
  if (!plan) return;
  const cny = plan.cny && importCny.value ? { from: importCnyFrom.value, to: importCnyTo.value } : null;
  if (cny && (!cny.from || !cny.to || cny.to < cny.from)) { emit("toast", "春節區間日期不正確"); return; }
  store.holidays = applyHolidayImport(store.holidays, plan, cny);
  await saveGlobal("holidays");
  importPlan.value = null;
  const first = earliestDate(plan, cny);
  const parts = [`國定假日 ${plan.days.length} 天`, plan.workdays.length ? `補班日 ${plan.workdays.length} 天` : "", cny ? `春節區間 ${cny.from}～${cny.to}` : ""];
  await run(first ? ymOfDate(first) : null, `匯入 ${plan.year} 年政府辦公日曆：${parts.filter(Boolean).join("、")}`);
}

const newWorkday = ref("");
async function addWorkday() {
  if (!newWorkday.value || store.holidays.workdays.includes(newWorkday.value)) return;
  store.holidays.workdays.push(newWorkday.value);
  store.holidays.workdays.sort();
  await saveGlobal("holidays");
  await run(ymOfDate(newWorkday.value), `新增補班日 ${newWorkday.value}`);
  newWorkday.value = "";
}
async function removeWorkday(d: string) {
  store.holidays.workdays = store.holidays.workdays.filter(x => x !== d);
  await saveGlobal("holidays");
  await run(ymOfDate(d), `移除補班日 ${d}`);
}

const cnyFrom = ref(""), cnyTo = ref("");
async function addCny() {
  if (!cnyFrom.value || !cnyTo.value || cnyTo.value < cnyFrom.value) return;
  store.holidays.cny.push({ from: cnyFrom.value, to: cnyTo.value });
  await saveGlobal("holidays");
  await run(ymOfDate(cnyFrom.value), "設定春節輪值區間");
  cnyFrom.value = ""; cnyTo.value = "";
}
async function removeCny(i: number) {
  const r = store.holidays.cny.splice(i, 1)[0];
  await saveGlobal("holidays");
  await run(ymOfDate(r.from), "移除春節輪值區間");
}

// ── 國定假日抽籤 ─────────────────────────────────────────────
function dutyOf(date: string) {
  const y = date.slice(0, 4);
  store.holidayDuty[y] ??= {};
  store.holidayDuty[y][date] ??= { D: null, N: null };
  return store.holidayDuty[y][date];
}
async function setDuty(date: string, code: "D" | "N", id: string) {
  dutyOf(date)[code] = id || null;
  await saveGlobal("holidayDuty");
  await run(ymOfDate(date), `國定假日抽籤結果變更（${date}）`, false);
}
const inCnyDate = (d: string) => inCnyRange(store.holidays, d);
const isNormalDay = (d: string) => !!store.holidays.cnyNormal?.includes(d);

// ── 8-4 ─────────────────────────────────────────────────────
const log84 = computed(() => [...store.duty84.log].sort((a, b) => b.date.localeCompare(a.date)).slice(0, 40));
async function set84Person(e: Duty84Entry, id: string) {
  e.personId = id || null;
  e.manual = true;
  await saveGlobal("duty84");
  await run(ymOfDate(e.date), `8-4 人選手動調整（${e.date}）`);
}
async function remove84Date(e: Duty84Entry) {
  store.duty84.removedDates.push(e.date);
  store.duty84.addedDates = store.duty84.addedDates.filter(d => d !== e.date);
  await saveGlobal("duty84");
  await run(ymOfDate(e.date), `取消 8-4 日期 ${e.date}`);
}
async function setInclude84Cny(on: boolean) {
  store.duty84.includeCny = on;
  await saveGlobal("duty84");
  const first = cnyDutyRanges(store.holidays).find(r => r.to >= new Date().toISOString().slice(0, 10));
  await run(first ? ymOfDate(first.from) : null, on ? "8-4 計入春節" : "8-4 不計入春節");
}
const new84 = ref("");
async function add84Date() {
  if (!new84.value) return;
  store.duty84.addedDates.push(new84.value);
  store.duty84.removedDates = store.duty84.removedDates.filter(d => d !== new84.value);
  await saveGlobal("duty84");
  await run(ymOfDate(new84.value), `新增 8-4 日期 ${new84.value}`);
  new84.value = "";
}

// ── 春節 ────────────────────────────────────────────────────
/** 選定年度的春節：「去年最後一天」的設定決定今年從誰起輪，所以列的是前一年 */
const cnyRangesOfYear = computed(() => store.holidays.cny.map((r, i) => ({ r, i })).filter(({ r }) => r.from.startsWith(year.value)));
const cnyYears = computed(() => {
  const ys = new Set(cnyRangesOfYear.value.map(({ r }) => String(Number(r.from.slice(0, 4)) - 1)));
  return [...ys].sort();
});
async function setLast(kind: "D" | "N", y: string, id: string) {
  if (kind === "D") store.cny.lastD[y] = id || null;
  else (store.cny.lastN ??= {})[y] = id || null;
  await saveGlobal("cny");
  const next = cnyDutyRanges(store.holidays).find(r => r.year === String(Number(y) + 1));
  await run(next ? ymOfDate(next.from) : null, `春節輪序起點調整（上次${kind === "D" ? "白八" : "夜八"}）`);
}
/** 春節區間每一天（含指定為一般日的） */
const cnyDays = computed(() => cnyDutyRanges(store.holidays).filter(r => r.year === year.value).flatMap(r => {
  const out: string[] = [];
  for (let d = r.from; d <= r.to; d = addDays(d, 1)) out.push(d);
  return out;
}));
async function toggleNormal(d: string) {
  const set = new Set(store.holidays.cnyNormal ?? []);
  if (set.has(d)) set.delete(d); else set.add(d);
  store.holidays.cnyNormal = [...set].sort();
  await saveGlobal("holidays");
  await run(ymOfDate(d), `春節 ${d} ${set.has(d) ? "改為一般日（照常上班）" : "改回春節輪值"}`);
}
/** 春節輪值表上這天的 D／N */
const cnyLogOf = (d: string) => store.cny.log.find(e => e.date === d);

// ── 春節獨立輪序 ──
const cnyOrder = computed(() => cnyOrderIds(store.cny, store.people).map(id => personById(id)!).filter(Boolean));
/** 尚未加入春節輪序的人（已設定獨立輪序時才有意義）：在職、非春節免輪 */
const cnyOutside = computed(() => {
  if (!store.cny.order) return [];
  const inOrder = new Set(store.cny.order);
  return people.value.filter(p => p.active && !p.exemptCny && !inOrder.has(p.id));
});
const newcomerYear = ref(nextCnyYear(store.holidays.cny, new Date().toISOString().slice(0, 10)));
const joinOf = (id: string) => store.cny.join?.[id];
/** swap：換班或取消換班，已發布的班表一起改 */
async function saveCny(next: CnyDoc, reason: string, fromYm?: string, notices: NoticeItem[] = [], swap?: "do" | "undo") {
  const before = store.cny.log;
  store.cny = next;
  await saveGlobal("cny");
  if (notices.length) { store.notices.push(...notices); await saveGlobal("notices"); }
  const first = cnyDutyRanges(store.holidays).find(r => r.to >= new Date().toISOString().slice(0, 10));
  await run(fromYm ?? (first ? ymOfDate(first.from) : null), reason, true, swap ? () => syncCnyToSchedule(before, swap === "undo") : undefined);
}

// ── 春節換班（super）：點表上的 D／N ──
const md = (d: string) => `${Number(d.slice(5, 7))}/${Number(d.slice(8))}`;
const cnyPick = ref<{ date: string; code: "D" | "N"; from: string } | null>(null);
const cnySwapTo = ref(""), cnySwapMode = ref<"give" | "swap">("give"), cnySwapBack = ref(""), cnySwapNote = ref("");
function pickCny(d: string, code: "D" | "N") {
  const id = cnyLogOf(d)?.[code];
  if (!props.isSuper || busy.value || !id) return;
  cnyPick.value = { date: d, code, from: id };
  cnySwapTo.value = ""; cnySwapMode.value = "give"; cnySwapBack.value = ""; cnySwapNote.value = "";
}
const cnyBackOptions = computed(() => {
  const p = cnyPick.value, to = cnySwapTo.value;
  if (!p || !to) return [];
  const y = p.date.slice(0, 4);
  return store.cny.log.filter(e => e.date.startsWith(y)).flatMap(e =>
    (["D", "N"] as const).filter(c => e[c] === to).map(c => ({ key: `${e.date}|${c}`, label: `${e.date}（${wd(e.date)}）${c}` })));
});
const cnyIsSwapped = (d: string, code: "D" | "N") => cnyLogOf(d)?.orig?.[code] !== undefined;
async function confirmCnySwap() {
  const p = cnyPick.value;
  if (!p || !cnySwapTo.value) return;
  const cells: CnySwapCell[] = [{ ...p, to: cnySwapTo.value }];
  if (cnySwapMode.value === "swap") {
    if (!cnySwapBack.value) { emit("toast", "請選對方要換回來的班"); return; }
    const [date, code] = cnySwapBack.value.split("|") as [string, "D" | "N"];
    cells.push({ date, code, from: cnySwapTo.value, to: p.from });
  }
  let next: CnyDoc;
  try { next = addCnySwap(store.cny, cells, actorName(), new Date().toISOString(), cnySwapNote.value.trim()); }
  catch (e) { emit("toast", (e as Error).message); return; }
  const now = new Date().toISOString();
  const notices = cnySwapNotices(cells, id => name(id)).map(n => notice(n.personId, n.text, now));
  const what = cells.map(c => `${md(c.date)} ${c.code} ${name(c.from)}→${name(c.to)}`).join("、");
  cnyPick.value = null;
  await saveCny(next, `春節${cells.length > 1 ? "互換" : "換人"}：${what}`, cells.map(c => ymOfDate(c.date)).sort()[0], notices, "do");
}
const cnySwapGroups = computed(() => {
  const groups = new Map<string, CnySwap[]>();
  for (const x of store.cny.swaps ?? []) groups.set(x.group, [...(groups.get(x.group) ?? []), x]);
  return [...groups.entries()].map(([group, xs]) => ({
    group, active: xs.every(x => cnySwapActive(store.cny, x)), note: xs[0].note ?? "",
    text: xs.map(x => `${x.date} ${x.code}：${name(x.from)} → ${name(x.to)}`).join("；"),
    from: xs.map(x => ymOfDate(x.date)).sort()[0], xs,
  })).sort((a, b) => b.xs[0].date.localeCompare(a.xs[0].date));
});
async function cancelCnySwap(g: { group: string; text: string; from: string; xs: CnySwap[] }) {
  if (!confirm(`取消這筆換班，還給原本的人？\n${g.text}`)) return;
  const now = new Date().toISOString();
  const notices = g.xs.flatMap(x => [notice(x.to, `過年 ${md(x.date)} 的 ${x.code} 已取消由你上`, now), notice(x.from, `過年 ${md(x.date)} 的 ${x.code} 還給你上`, now)]);
  await saveCny(removeCnySwap(store.cny, g.group), `取消春節換班：${g.text}`, g.from, notices, "undo");
}
/** 關病房：放假前幾天開始春節輪值（整段提前） */
const closeDays = ref(store.holidays.cnyCloseDays ?? 0);
watch(() => store.holidays.cnyCloseDays, v => { closeDays.value = v ?? 0; });
async function saveCloseDays() {
  const n = Math.max(0, Math.min(7, Math.trunc(Number(closeDays.value) || 0)));
  closeDays.value = n;
  if (n === (store.holidays.cnyCloseDays ?? 0)) return;
  const old = store.holidays.cnyCloseDays ?? 0;
  store.holidays.cnyCloseDays = n;
  await saveGlobal("holidays");
  // 從較早的那個版本的第一天開始重算（提前可能跨到上個月）
  const today = new Date().toISOString().slice(0, 10);
  const r = [...store.holidays.cny].sort((a, b) => a.from.localeCompare(b.from)).find(x => x.to >= today);
  await run(r ? ymOfDate(addDays(r.from, -Math.max(n, old))) : null, n ? `春節輪值改從關病房算（放假前 ${n} 天）` : "春節輪值改回從放假第一天算");
}
const cnyPaste = ref("");
const showPaste = ref(false);
async function applyPaste() {
  const r = parseCnyOrderText(cnyPaste.value, store.people);
  if (!r.order.length) { emit("toast", "沒有比對到任何人員"); return; }
  if (r.unknown.length && !confirm(`以下名字在人員名單找不到，會略過：\n${r.unknown.join("、")}\n\n仍要套用？`)) return;
  await saveCny({ ...store.cny, order: r.order, join: r.join }, `春節輪序改為貼上的名單（${r.order.length} 人）`);
  cnyPaste.value = ""; showPaste.value = false;
}
async function startOwnOrder() {
  await saveCny({ ...store.cny, order: cnyOrderIds(store.cny, store.people) }, "春節改用獨立輪序（複製人員名單順序）");
}
async function useMasterOrder() {
  if (!confirm("改回沿用人員名單順序（與 8-4 共用）？獨立輪序與新人設定會清除。")) return;
  const next = { ...store.cny };
  delete next.order; delete next.join;
  await saveCny(next, "春節改回沿用人員名單順序");
}
const moveCnyP = (id: string, delta: number) => saveCny(moveCny(store.cny, store.people, id, delta), `春節輪序移動 ${name(id)}`);
const removeCnyP = (id: string) => saveCny(removeFromCny(store.cny, store.people, id), `春節輪序移出 ${name(id)}`);
const addNewcomer = (id: string, mode: "bottom" | "lead") => saveCny(addCnyNewcomer(store.cny, store.people, id, newcomerYear.value, mode),
  `春節輪序加入新人 ${name(id)}（${newcomerYear.value} 起，${mode === "lead" ? "第一個輪" : "排最下面"}）`);
async function clearJoin(id: string) {
  const join = { ...(store.cny.join ?? {}) };
  delete join[id];
  await saveCny({ ...store.cny, join }, `春節取消新人設定 ${name(id)}`);
}
</script>

<template>
  <div class="h-full flex flex-col text-xs">
    <!-- 子標籤 + 年度（左右箭頭） -->
    <SubTabs v-model="section" :tabs="SECTIONS">
      <!-- 年度緊接在子標籤後面，不推到最右邊 -->
      <div v-if="sectionYearly" class="ml-3 pl-3 border-l border-hairline flex items-center gap-1" role="group" aria-label="切換年度">
        <button class="size-7 rounded-lg text-sm text-fg-secondary hover:bg-elevated disabled:opacity-30 cursor-pointer disabled:cursor-default"
          :disabled="Number(year) <= yearBounds.min" aria-label="上一年" title="上一年" @click="shiftYear(-1)">‹</button>
        <span class="min-w-14 text-center font-semibold text-fg tabular-nums">{{ year }} 年</span>
        <button class="size-7 rounded-lg text-sm text-fg-secondary hover:bg-elevated disabled:opacity-30 cursor-pointer disabled:cursor-default"
          :disabled="Number(year) >= yearBounds.max" aria-label="下一年" title="下一年" @click="shiftYear(1)">›</button>
        <button v-if="year !== THIS_YEAR" class="ml-1 px-2 py-1 rounded text-muted hover:text-fg hover:bg-elevated cursor-pointer" @click="year = THIS_YEAR">回今年</button>
      </div>
    </SubTabs>

    <div class="flex-1 min-h-0 overflow-y-auto p-5 space-y-8">
    <!-- 月份 -->
    <section v-if="section === 'months'" class="space-y-2">
      <div class="flex items-center gap-2">
        <h2 class="text-sm font-semibold text-fg">各月配額與標記</h2>
        <span class="text-muted">系統自動維持下個月起 6 個月：前 3 個月預填 8-4、國定假日、週末輪序與春節，其餘為遠期（只開放登記休假）</span>
        <button class="ml-auto px-2 py-1 text-muted hover:text-fg disabled:opacity-40" :disabled="busy || !firstOpenYm()"
          @click="run(null, '手動重新計算', isSuper)">重新計算</button>
      </div>
      <div class="flex flex-wrap gap-2">
        <button v-for="ym in sortedYms()" :key="ym" class="border rounded px-3 py-1.5 bg-elevated"
          :class="selYm === ym ? 'border-accent' : 'border-hairline'" @click="selYm = selYm === ym ? null : ym">
          <span class="font-semibold text-fg">{{ ym }}</span>
          <span class="ml-2" :class="store.months[ym].status === 'open' ? 'text-accent' : 'text-muted'">
            {{ STATUS_LABEL[store.months[ym].status] }}{{ store.months[ym].prefilled === false ? "・遠期" : "" }}
          </span>
        </button>
        <template v-if="!sortedYms().length">
          <span class="text-muted">尚無月份：可從「Excel 匯入」匯入起點月份，或以本群組在職人員建立下個月</span>
          <button class="px-2 py-1 border border-hairline rounded hover:bg-elevated disabled:opacity-40" :disabled="busy" @click="firstMonth">建立第一個月份</button>
        </template>
      </div>
      <div v-if="selYm" class="pt-2">
        <div class="text-fg-secondary mb-1">{{ selYm }} 配額{{ store.months[selYm].status === 'published' ? '（定案）' : '（預估）' }}</div>
        <QuotaPreview :ym="selYm" />
      </div>
    </section>

    <!-- 國定假日與抽籤 -->
    <section v-if="section === 'holidays'" class="space-y-2">
      <div class="flex items-center gap-2">
        <h2 class="text-sm font-semibold text-fg">國定假日與抽籤結果</h2>
        <span v-if="!isSuper" class="ml-auto text-muted">國定假日、春節、8-4 為全院共用，由 super 維護</span>
        <button v-else class="ml-auto px-2 py-1 border border-hairline rounded hover:bg-elevated disabled:opacity-40" :disabled="busy || importing"
          @click="fetchHolidayPlan">{{ importing ? "取得中…" : `↓ 從政府辦公日曆匯入 ${year} 年` }}</button>
      </div>
      <p class="text-muted">抽籤在系統外進行，這裡填入每個國定假日 D、N 由誰上；春節區間內不抽籤。用上方的年度箭頭切到下一年，就能匯入下一年度。
        <button class="underline hover:text-accent" title="國定假日／院定休假（休假日仍須排值班）・需院內網路" @click="openUrl(HOSPITAL_LEAVE_URL)">📅 醫院公告休假 ↗</button>
      </p>
      <div v-if="importPlan" class="border border-accent/40 rounded p-3 space-y-2 bg-accent/5">
        <div class="font-semibold text-fg">{{ importPlan.year }} 年政府辦公日曆：確認後新增（已存在的 {{ importPlan.existing }} 天不變）</div>
        <div v-if="importPlan.days.length">
          <span class="text-fg-secondary">國定假日 {{ importPlan.days.length }} 天：</span>
          <span v-for="d in importPlan.days" :key="d.date" class="inline-block mr-2">{{ d.date.slice(5) }}（{{ wd(d.date) }}）{{ d.name }}</span>
        </div>
        <div v-if="importPlan.workdays.length">
          <span class="text-fg-secondary">補班日：</span>{{ importPlan.workdays.join("、") }}
        </div>
        <div v-if="importPlan.cny" class="flex items-center gap-2 flex-wrap">
          <label class="flex items-center gap-1 cursor-pointer"><input v-model="importCny" type="checkbox" /> 同時設定春節輪值區間（全外科）</label>
          <template v-if="importCny">
            <input v-model="importCnyFrom" type="date" class="sched-input" /> ～ <input v-model="importCnyTo" type="date" class="sched-input" />
            <span class="text-muted">預設為春節連假，可調整</span>
          </template>
        </div>
        <div class="flex gap-2">
          <button class="px-3 py-1 bg-accent hover:bg-accent-hover text-white rounded disabled:opacity-40" :disabled="busy" @click="confirmHolidayImport">確認匯入</button>
          <button class="px-2 py-1 text-muted" @click="importPlan = null">取消</button>
        </div>
      </div>
      <table>
        <thead class="text-muted text-left">
          <tr><th class="px-2 py-1">日期</th><th class="px-2">名稱</th><th class="px-2">D</th><th class="px-2">N</th><th></th></tr>
        </thead>
        <tbody>
          <tr v-if="!holidaysOfYear.length"><td colspan="5" class="px-2 py-3 text-muted">{{ year }} 年尚無國定假日</td></tr>
          <tr v-for="[d, n] in holidaysOfYear" :key="d" class="border-t border-hairline">
            <td class="px-2 py-1 whitespace-nowrap">{{ d }}（{{ wd(d) }}）</td>
            <td class="px-2">{{ n }}</td>
            <template v-if="inCnyDate(d)">
              <td colspan="2" class="px-2 text-muted">{{ isNormalDay(d) ? "一般日（照常上班）" : "春節輪值" }}</td>
            </template>
            <template v-else>
              <td class="px-2">
                <select class="sched-input" :value="store.holidayDuty[d.slice(0, 4)]?.[d]?.D ?? ''" @change="setDuty(d, 'D', ($event.target as HTMLSelectElement).value)">
                  <option value="">—</option>
                  <option v-for="p in dutyCandidates(d)" :key="p.id" :value="p.id">{{ p.name }}</option>
                </select>
              </td>
              <td class="px-2">
                <select class="sched-input" :value="store.holidayDuty[d.slice(0, 4)]?.[d]?.N ?? ''" @change="setDuty(d, 'N', ($event.target as HTMLSelectElement).value)">
                  <option value="">—</option>
                  <option v-for="p in dutyCandidates(d)" :key="p.id" :value="p.id">{{ p.name }}</option>
                </select>
              </td>
            </template>
            <td class="px-2"><button v-if="isSuper" class="text-muted hover:text-danger" :disabled="busy" @click="removeHoliday(d)">移除</button></td>
          </tr>
        </tbody>
      </table>
      <div v-if="isSuper" class="flex items-center gap-2">
        <input v-model="newHolDate" type="date" class="sched-input" />
        <input v-model="newHolName" placeholder="名稱" class="sched-input w-32" />
        <button class="px-2 py-1 border border-hairline rounded hover:bg-elevated" :disabled="busy" @click="addHoliday">新增國定假日</button>
      </div>
      <div class="flex items-center gap-2 flex-wrap">
        <span class="text-fg-secondary">補班日（視為平日）</span>
        <span v-for="d in store.holidays.workdays.filter(x => x.startsWith(year))" :key="d" class="px-2 py-0.5 rounded bg-elevated border border-hairline">
          {{ d }} <button v-if="isSuper" class="text-muted hover:text-danger ml-1" @click="removeWorkday(d)">×</button>
        </span>
        <template v-if="isSuper">
          <input v-model="newWorkday" type="date" class="sched-input" />
          <button class="px-2 py-1 border border-hairline rounded hover:bg-elevated" :disabled="busy" @click="addWorkday">新增</button>
        </template>
      </div>
    </section>

    <!-- 春節 -->
    <section v-if="section === 'cny'" class="space-y-2">
      <h2 class="text-sm font-semibold text-fg">春節輪值（全外科）</h2>
      <p class="text-muted">區間內病房合併：每天 D、N 各一人，依春節輪序往下輪。D 從去年最後一天白八的下一位接；
        有指定去年最後一天的夜八時，N 從那個人的下一位接，否則 N＝前一天的 D，第一天的 N 由今年最後一天的白八值（每人當年 1D1N）。
        醫院有上班的日子可改成「一般日」：不排春節輪值、不算國定假日，平日照常、週末照週末輪序。</p>
      <div class="flex items-center gap-2 flex-wrap">
        <span v-if="!cnyRangesOfYear.length" class="text-muted">{{ year }} 年尚未設定春節區間</span>
        <span v-for="{ r, i } in cnyRangesOfYear" :key="r.from" class="px-2 py-0.5 rounded bg-elevated border border-hairline">
          放假 {{ r.from }} ～ {{ r.to }}<template v-if="store.holidays.cnyCloseDays">，輪值 {{ addDays(r.from, -store.holidays.cnyCloseDays) }} ～ {{ addDays(r.to, -store.holidays.cnyCloseDays) }}</template>
          <button v-if="isSuper" class="text-muted hover:text-danger ml-1" @click="removeCny(i)">×</button>
        </span>
        <template v-if="isSuper">
          <input v-model="cnyFrom" type="date" class="sched-input" /> ～ <input v-model="cnyTo" type="date" class="sched-input" />
          <button class="px-2 py-1 border border-hairline rounded hover:bg-elevated" :disabled="busy" @click="addCny">新增區間</button>
        </template>
      </div>
      <div class="flex items-center gap-2 flex-wrap">
        <span class="text-fg-secondary">關病房：放假前</span>
        <input v-model.number="closeDays" type="number" min="0" max="7" class="sched-input w-16" :disabled="!isSuper || busy" @change="saveCloseDays" />
        <span class="text-fg-secondary">天開始輪值</span>
        <span class="text-muted">（值班從關病房那天起算，整段提前、天數不變；0＝從放假第一天算）</span>
      </div>
      <div v-for="y in cnyYears" :key="y" class="flex items-center gap-2 flex-wrap">
        <span class="text-fg-secondary">{{ y }} 年春節最後一天</span>
        <span>白八（D）</span>
        <select class="sched-input" :disabled="!isSuper" :value="store.cny.lastD[y] ?? ''" @change="setLast('D', y, ($event.target as HTMLSelectElement).value)">
          <option value="">—</option>
          <option v-for="p in people" :key="p.id" :value="p.id">{{ p.name }}（{{ p.unit || "外單位" }}）</option>
        </select>
        <span class="ml-2">夜八（N）</span>
        <select class="sched-input" :disabled="!isSuper" :value="store.cny.lastN?.[y] ?? ''" @change="setLast('N', y, ($event.target as HTMLSelectElement).value)">
          <option value="">— 未指定（N＝前一天的 D，第一天＝今年最後 D）</option>
          <option v-for="p in people" :key="p.id" :value="p.id">{{ p.name }}（{{ p.unit || "外單位" }}）</option>
        </select>
      </div>

      <!-- 春節輪序 -->
      <div class="border border-hairline rounded p-3 space-y-2 max-w-2xl">
        <div class="flex items-center gap-2 flex-wrap">
          <span class="font-semibold text-fg">春節輪序</span>
          <span class="text-muted">{{ store.cny.order ? "獨立順序（與 8-4 分開）" : "目前沿用人員名單順序（與 8-4 共用）" }}</span>
          <template v-if="isSuper">
            <button v-if="!store.cny.order" class="ml-auto px-2 py-1 border border-hairline rounded hover:bg-elevated" :disabled="busy"
              @click="startOwnOrder">改用獨立順序</button>
            <button class="px-2 py-1 border border-hairline rounded hover:bg-elevated" :class="store.cny.order ? 'ml-auto' : ''" :disabled="busy"
              @click="showPaste = !showPaste">貼上名單</button>
            <button v-if="store.cny.order" class="px-2 py-1 text-muted hover:text-fg" :disabled="busy" @click="useMasterOrder">改回人員名單順序</button>
          </template>
        </div>
        <div v-if="showPaste && isSuper" class="space-y-1">
          <p class="text-muted">每行一人，由上到下就是輪序；可帶序號。名字後加「(2028需值班)」表示 2028 年起才值班、那年第一天由他起輪。</p>
          <textarea v-model="cnyPaste" rows="8" class="sched-input w-full font-mono" placeholder="1 王小明&#10;2 陳小華 (2028需值班)&#10;3 林小美"></textarea>
          <button class="px-2 py-1 border border-hairline rounded hover:bg-elevated" :disabled="busy || !cnyPaste.trim()" @click="applyPaste">套用</button>
        </div>
        <table>
          <tbody>
            <tr v-for="(p, i) in cnyOrder" :key="p.id" class="border-t border-hairline" :class="{ 'opacity-50': !p.active || p.exemptCny }">
              <td class="px-2 py-0.5 text-muted text-right">{{ i + 1 }}</td>
              <td class="px-2 whitespace-nowrap">{{ p.name }}<span class="text-muted">（{{ p.unit || "外單位" }}）</span></td>
              <td class="px-2 text-muted">{{ !p.active ? "停用" : p.exemptCny ? "春節免輪" : "" }}</td>
              <td class="px-2 whitespace-nowrap">
                <template v-if="joinOf(p.id)">
                  <span class="text-accent">{{ joinOf(p.id)!.year }} 起值班{{ joinOf(p.id)!.lead ? "・當年第一個輪" : "" }}</span>
                  <button v-if="isSuper && store.cny.order" class="ml-1 text-muted hover:text-danger" :disabled="busy" title="取消新人設定" @click="clearJoin(p.id)">×</button>
                </template>
              </td>
              <td v-if="isSuper && store.cny.order" class="px-1 whitespace-nowrap">
                <button class="px-1 text-muted hover:text-fg disabled:opacity-30" :disabled="busy || i === 0" title="上移" @click="moveCnyP(p.id, -1)">↑</button>
                <button class="px-1 text-muted hover:text-fg disabled:opacity-30" :disabled="busy || i === cnyOrder.length - 1" title="下移" @click="moveCnyP(p.id, 1)">↓</button>
                <button class="px-1 text-muted hover:text-danger" :disabled="busy" title="移出春節輪序" @click="removeCnyP(p.id)">移出</button>
              </td>
            </tr>
          </tbody>
        </table>
        <div v-if="isSuper && cnyOutside.length" class="space-y-1 pt-1">
          <div class="flex items-center gap-2">
            <span class="text-fg-secondary">尚未加入春節輪序（{{ cnyOutside.length }} 人）</span>
            <span class="text-muted">從</span>
            <input v-model="newcomerYear" class="sched-input w-16" maxlength="4" />
            <span class="text-muted">年春節開始值班</span>
          </div>
          <div v-for="p in cnyOutside" :key="p.id" class="flex items-center gap-2">
            <span class="w-40 truncate">{{ p.name }}<span class="text-muted">（{{ p.unit || "外單位" }}）</span></span>
            <button class="px-2 py-0.5 border border-hairline rounded hover:bg-elevated" :disabled="busy || !/^\d{4}$/.test(newcomerYear)"
              @click="addNewcomer(p.id, 'bottom')">排最下面</button>
            <button class="px-2 py-0.5 border border-hairline rounded hover:bg-elevated" :disabled="busy || !/^\d{4}$/.test(newcomerYear)"
              @click="addNewcomer(p.id, 'lead')">{{ newcomerYear }} 第一個輪</button>
          </div>
        </div>
      </div>

      <table v-if="cnyDays.length">
        <tbody>
          <tr v-for="d in cnyDays" :key="d" class="border-t border-hairline" :class="{ 'opacity-60': isNormalDay(d) }">
            <td class="px-2 py-1 whitespace-nowrap">{{ d }}（{{ wd(d) }}）</td>
            <template v-if="isNormalDay(d)">
              <td colspan="2" class="px-2 text-muted">一般日（照常上班）</td>
            </template>
            <template v-else>
              <td class="px-2" :class="isSuper ? 'cursor-pointer hover:text-accent' : ''" :title="isSuper ? '點一下換給別人上或互換' : ''" @click="pickCny(d, 'D')">
                D {{ name(cnyLogOf(d)?.D) }}<sup v-if="cnyIsSwapped(d, 'D')" class="text-warning">換</sup></td>
              <td class="px-2" :class="isSuper ? 'cursor-pointer hover:text-accent' : ''" :title="isSuper ? '點一下換給別人上或互換' : ''" @click="pickCny(d, 'N')">
                N {{ name(cnyLogOf(d)?.N) }}<sup v-if="cnyIsSwapped(d, 'N')" class="text-warning">換</sup></td>
            </template>
            <td class="px-2">
              <label class="flex items-center gap-1" :class="isSuper ? 'cursor-pointer' : ''">
                <input type="checkbox" :checked="isNormalDay(d)" :disabled="!isSuper || busy" @change="toggleNormal(d)" /> 一般日
              </label>
            </td>
          </tr>
        </tbody>
      </table>
      <p v-if="isSuper && cnyDays.length && !cnyPick" class="text-muted">點 D／N 的名字可以換給別人上或互換（輪序本身不變，雙方會收到通知；已發布的班表會一起改）。</p>
      <div v-if="cnyPick" class="border border-accent rounded p-3 space-y-2 max-w-2xl">
        <div class="font-semibold">{{ cnyPick.date }}（{{ wd(cnyPick.date) }}）{{ cnyPick.code }}：{{ name(cnyPick.from) }}</div>
        <div class="flex items-center gap-3">
          <label class="flex items-center gap-1 cursor-pointer"><input v-model="cnySwapMode" type="radio" value="give" /> 給別人上</label>
          <label class="flex items-center gap-1 cursor-pointer"><input v-model="cnySwapMode" type="radio" value="swap" /> 互換</label>
        </div>
        <div class="flex items-center gap-2 flex-wrap">
          <span>改由</span>
          <select v-model="cnySwapTo" class="sched-input" @change="cnySwapBack = ''">
            <option value="">— 選人 —</option>
            <option v-for="p in cnyOrder.filter(x => x.id !== cnyPick!.from && x.active)" :key="p.id" :value="p.id">{{ p.name }}（{{ p.unit || "外單位" }}）</option>
          </select>
          <template v-if="cnySwapMode === 'swap' && cnySwapTo">
            <span>，{{ name(cnySwapTo) }} 的</span>
            <select v-model="cnySwapBack" class="sched-input">
              <option value="">— 選班 —</option>
              <option v-for="o in cnyBackOptions" :key="o.key" :value="o.key">{{ o.label }}</option>
            </select>
            <span>換給 {{ name(cnyPick.from) }}</span>
            <span v-if="!cnyBackOptions.length" class="text-danger">對方今年沒有春節班，只能「給別人上」</span>
          </template>
        </div>
        <input v-model="cnySwapNote" placeholder="備註（選填）" class="sched-input w-full" />
        <div class="flex gap-2">
          <button class="px-3 py-1 border border-hairline rounded hover:bg-elevated" :disabled="busy" @click="cnyPick = null">取消</button>
          <button class="px-3 py-1 rounded bg-accent text-white disabled:opacity-40" :disabled="busy || !cnySwapTo || (cnySwapMode === 'swap' && !cnySwapBack)" @click="confirmCnySwap">確定</button>
        </div>
      </div>
      <div v-if="cnySwapGroups.length" class="space-y-1 max-w-2xl">
        <div class="text-fg-secondary">春節換班紀錄</div>
        <div v-for="g in cnySwapGroups" :key="g.group" class="flex items-center gap-2">
          <span :class="g.active ? '' : 'line-through text-muted'">{{ g.text }}</span>
          <span v-if="g.note" class="text-muted">（{{ g.note }}）</span>
          <span v-if="!g.active" class="text-danger">已失效（輪序改過）</span>
          <button v-if="isSuper" class="ml-auto px-2 py-0.5 border border-hairline rounded hover:bg-elevated" :disabled="busy" @click="cancelCnySwap(g)">取消</button>
        </div>
      </div>
    </section>

    <!-- 8-4 -->
    <section v-if="section === 'duty84'" class="space-y-2">
      <h2 class="text-sm font-semibold text-fg">8-4 輪值明細（全外科，最近 40 筆）</h2>
      <p class="text-muted">日期為每段連續休假的最後一天，春節輪值期間與春節放假（含開病房那天）不排；人選依人員名單順序接續、跳過 8-4 免輪。手動改人選後會保留，之後的日期接著往下輪。</p>
      <label class="flex items-center gap-1.5 w-fit" :class="isSuper ? 'cursor-pointer' : ''">
        <input type="checkbox" :checked="!!store.duty84.includeCny" :disabled="!isSuper || busy"
          @change="setInclude84Cny(($event.target as HTMLInputElement).checked)" />
        春節也排 8-4（春節連假最後一天算連假末日，照名單輪下去）
      </label>
      <div v-if="isSuper" class="flex items-center gap-2">
        <input v-model="new84" type="date" class="sched-input" />
        <button class="px-2 py-1 border border-hairline rounded hover:bg-elevated" :disabled="busy" @click="add84Date">新增日期</button>
      </div>
      <table>
        <thead class="text-muted text-left">
          <tr><th class="px-2 py-1">日期</th><th class="px-2">類型</th><th class="px-2">人員</th><th class="px-2">單位</th><th></th></tr>
        </thead>
        <tbody>
          <tr v-for="e in log84" :key="e.date" class="border-t border-hairline">
            <td class="px-2 py-1 whitespace-nowrap">{{ e.date }}（{{ wd(e.date) }}）</td>
            <td class="px-2 text-muted">{{ e.kind }}</td>
            <td class="px-2">
              <select class="sched-input" :class="{ warn: e.manual }" :disabled="!isSuper" :value="e.personId ?? ''" @change="set84Person(e, ($event.target as HTMLSelectElement).value)">
                <option value="">—</option>
                <option v-for="p in people" :key="p.id" :value="p.id">{{ p.code84 ? p.code84 + " " : "" }}{{ p.name }}</option>
              </select>
              <span v-if="e.manual" class="ml-1 text-warning">手動</span>
            </td>
            <td class="px-2 text-muted">{{ personById(e.personId)?.unit || "外單位" }}</td>
            <td class="px-2"><button v-if="isSuper" class="text-muted hover:text-danger" :disabled="busy" @click="remove84Date(e)">取消此日</button></td>
          </tr>
        </tbody>
      </table>
    </section>
    </div>
  </div>
</template>
