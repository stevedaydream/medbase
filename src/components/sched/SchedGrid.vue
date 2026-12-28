<script setup lang="ts">
import { ref, computed, watch, onMounted, onUnmounted, nextTick } from "vue";
import { useSchedStore, personById, saveMonth, appendLog, actorName, recompute, personLedger, leaveRulesOf } from "@/composables/useSchedStore";
import { lowBalances, fmtLeave, LEAVE_LABELS } from "@/shared/sched/leave";
import { useGridEditor, type Layer, type CellRef, type EditReason } from "@/composables/useGridEditor";
import { useSchedSession } from "@/composables/useSchedSession";
import { computeQuotas } from "@/shared/sched/engine/quota";
import { cellFnOf } from "@/shared/sched/engine/prefill";
import { needOf, tableNeed, setDayNeed, staffIds, staffPhases, staffPhaseText } from "@/shared/sched/engine/staffing";
import { validate, personStats, dayStats, shiftMap, type Issue, type GridCtx } from "@/shared/sched/engine/validate";
import { daysIn, dayTypeOf, dowOf, dateStr, WEEKDAY_LABEL, prevYm, nextYm, inCny } from "@/shared/sched/calendar";
import { useUiSettings } from "@/stores/uiSettings";
import { desktopShiftColors } from "./shiftColors";
import { dayMark } from "@/shared/sched/holidayLabel";
import { cellKey, CONSTRAINT_MARKS, FLAG_DEFS, isNewOn, type Flags, type Need, type MonthDoc, type RosterEntry, type SnapshotDoc } from "@/shared/sched/types";

const props = defineProps<{ ym: string; layer: Layer; showInactive: boolean; hasLock: boolean; postEdit: boolean; todayDay: number | null }>();
const emit = defineEmits<{
  toast: [msg: string]; issues: [list: Issue[]]; focus: [cell: CellRef | null]; showlog: [cell: CellRef];
  needreason: [count: number]; swap: [cell: CellRef]; prefillswap: [cell: CellRef];
}>();

const store = useSchedStore();
const ui = useUiSettings();
const ymRef = computed(() => props.ym);
const layerRef = computed(() => props.layer);
const ed = useGridEditor(ymRef, layerRef, computed(() => props.hasLock), computed(() => props.postEdit));

const nd = computed(() => daysIn(props.ym));
const days = computed(() => Array.from({ length: nd.value }, (_, i) => i + 1));
// 新人獨立排班：排在正式人員之後，另起一區
const rows = computed(() => {
  const list = (ed.month.value?.roster ?? []).filter(r => props.showInactive || r.flags.active);
  return [...list.filter(r => !r.flags.noStaff), ...list.filter(r => r.flags.noStaff)];
});
const firstNew = computed(() => rows.value.find(r => r.flags.noStaff)?.personId ?? null);
const rowIds = computed(() => rows.value.map(r => r.personId));
const sm = computed(() => shiftMap(store.shifts));
const items = computed(() => store.quotaItems.filter(i => i.enabled));

// ── 資料與檢核 ────────────────────────────────────────────────
const isMark = (v: string) => (CONSTRAINT_MARKS as readonly string[]).includes(v);
const cellFn = computed(() => {
  const m = ed.month.value, pb = ed.prebook.value;
  if (!m) return () => "";
  if (props.layer === "pre") return (id: string, d: number) => { const v = pb?.cells[cellKey(id, d)]?.v ?? ""; return isMark(v) ? "" : v; };
  return (id: string, d: number) => m.schedule[id]?.[d - 1] ?? "";
});

const quota = computed(() => {
  const m = ed.month.value;
  if (!m) return null;
  return computeQuotas({ month: m, holidays: store.holidays, shifts: store.shifts, items: store.quotaItems, cell: cellFnOf(m, ed.prebook.value) });
});
const targets = computed(() => {
  const m = ed.month.value;
  if (!m) return {};
  return m.status === "published" && m.frozenQuotas ? m.frozenQuotas : quota.value?.quotas ?? {};
});
const approved = computed(() => new Set((ed.month.value?.changeLog ?? []).filter(c => c.approved).map(c => c.personId)));
const changedCells = computed(() => new Set((ed.month.value?.changeLog ?? []).map(c => `${c.personId}|${c.day}`)));
const swapCells = computed(() => new Set((ed.month.value?.swaps ?? []).flatMap(s => [`${s.a}|${s.day}`, `${s.b}|${s.day}`])));
/** 預班層：預填換人的格子（交出去的人與接手的人都標 ⇄） */
const prefillSwapTip = computed(() => {
  const out = new Map<string, string>();
  const nm = (id: string) => store.people.find(p => p.id === id)?.name ?? id;
  for (const sw of ed.month.value?.prefillSwaps ?? []) {
    const t = `預填換人：${sw.code} ${nm(sw.from)} → ${nm(sw.to)}（輪序不變）${sw.note ? `
${sw.note}` : ""}`;
    out.set(`${sw.to}|${sw.day}`, t);
    out.set(`${sw.from}|${sw.day}`, t);
  }
  return out;
});
/** 開放預班時檢視 Excel 上傳的排班：和預班（含系統預填）不同的格子 */
function excelDiff(id: string, d: number): string {
  const m = ed.month.value;
  if (props.layer !== "sched" || m?.status !== "open") return "";
  const v = ed.prebook.value?.cells[cellKey(id, d)]?.v ?? "";
  const pre = isMark(v) ? "" : v;
  return pre !== (m.schedule[id]?.[d - 1] ?? "") ? `Excel 改過（預填：${pre || "空白"}）` : "";
}

const prevTail = computed(() => {
  const pm = store.months[prevYm(props.ym)];
  if (!pm) return undefined;
  const pnd = daysIn(pm.ym);
  return Object.fromEntries(Object.entries(pm.schedule).map(([id, arr]) => [id, arr.slice(Math.max(0, pnd - 7))]));
});

const ctx = computed<GridCtx | null>(() => {
  const m = ed.month.value;
  if (!m || !quota.value) return null;
  return {
    month: m, prebook: ed.prebook.value, holidays: store.holidays, shifts: store.shifts, items: items.value,
    rules: store.rules, cell: cellFn.value, prevTail: prevTail.value, targets: targets.value,
    offSlots: quota.value.offSlots, name: id => personById(id)?.name ?? "?", approved: approved.value,
  };
});
/** 假別餘額不足（ADR-027）：本月有排、扣完低於門檻；只提醒不擋 */
const leaveWarn = computed(() => {
  const m = ed.month.value;
  const out = new Map<string, { text: string; title: string; negative: boolean }>();
  if (!m) return out;
  const rules = leaveRulesOf();
  for (const r of m.roster) {
    const low = lowBalances(personLedger(r.personId, props.ym), props.ym, rules);
    if (!low.length) continue;
    const parts = low.map(x => `${LEAVE_LABELS[x.kind]} ${fmtLeave(x.hours, rules.hoursPerDay)}`);
    out.set(r.personId, { text: parts[0], title: `扣掉本月已排的假後剩餘：${parts.join("、")}`, negative: low.some(x => x.hours < 0) });
  }
  return out;
});
const leaveIssues = computed<Issue[]>(() => [...leaveWarn.value].map(([personId, w]) => ({
  rule: "R13", personId, day: null, message: `${personById(personId)?.name ?? "?"}：${w.title.replace("扣掉本月已排的假後剩餘：", "")}`,
})));
const issues = computed(() => [...(ctx.value ? validate(ctx.value) : []), ...leaveIssues.value]);
watch(issues, v => emit("issues", v), { immediate: true });
const issueAt = computed(() => {
  const map = new Map<string, Issue[]>();
  for (const i of issues.value) {
    if (!i.personId || !i.day) continue;
    const k = `${i.personId}|${i.day}`;
    if (!map.has(k)) map.set(k, []);
    map.get(k)!.push(i);
  }
  return map;
});
const dayIssue = computed(() => new Set(issues.value.filter(i => !i.personId && i.day).map(i => i.day!)));

const stats = computed(() => Object.fromEntries(rows.value.map(r => [r.personId, ctx.value ? personStats(ctx.value, r.personId) : null])));
const needs = computed(() => { const m = ed.month.value; return m ? days.value.map(d => needOf(m, d, store.holidays, store.cny.log)) : []; });
const dstats = computed(() => days.value.map(d => (ctx.value ? dayStats(ctx.value, d) : { D: 0, N: 0, S1: 0, off: 0 })));

// ── 表頭 ─────────────────────────────────────────────────────
function dayHead(d: number) {
  const date = dateStr(props.ym, d);
  const dt = dayTypeOf(props.ym, d, store.holidays);
  const tags: string[] = [];
  const mk = dayMark(store.holidays, date);
  if (mk) tags.push(mk.label);
  if (store.duty84.log.some(e => e.date === date)) tags.push("8-4");
  return { dow: WEEKDAY_LABEL[dowOf(props.ym, d)], rest: dt !== "weekday", tag: tags.join(" ") };
}
const heads = computed(() => days.value.map(dayHead));
/** 月中人力改變（新人併入、人力區段）：改變後的日子用灰底區分，再變一次就再深一階 */
const phases = computed(() => ed.month.value ? staffPhases(ed.month.value) : []);
const phaseText = computed(() => staffPhaseText(phases.value));
const phaseCls = (d: number) => { const n = phases.value[d - 1]?.level ?? 0; return n ? `phase phase-${Math.min(n, 3)}` : ""; };

// ── 格子樣式 ─────────────────────────────────────────────────
function display(id: string, d: number): string {
  return ed.read(props.layer, id, d);
}
function cellStyle(id: string, d: number) {
  const v = display(id, d);
  const s = sm.value.get(v);
  if (!s) return {};
  const c = desktopShiftColors(s.color, ui.resolvedDark);
  return { backgroundColor: c.bg, color: c.text };
}
function origin(id: string, d: number): "pre" | "sys" | "" {
  const c = ed.prebook.value?.cells[cellKey(id, d)];
  if (!c?.v || isMark(c.v)) return "";
  if (props.layer === "pre") return c.src === "sys" ? "sys" : "";
  return display(id, d) === c.v ? (c.src === "sys" ? "sys" : "pre") : "";
}
function markOf(id: string, d: number): string {
  if (props.layer === "pre") return "";
  const v = ed.prebook.value?.cells[cellKey(id, d)]?.v ?? "";
  return isMark(v) ? v : "";
}
const flagShort = (f: Flags) => FLAG_DEFS.filter(x => x.key !== "active" && f[x.key]).map(x => x.short).join(" ");
const rowFlags = (r: RosterEntry) => flagShort(r.flags) + (r.flags.noStaff && r.newUntil ? ` 至${r.newUntil}日` : "");

// ── 選取 ─────────────────────────────────────────────────────
const anchor = ref<CellRef | null>(null);
const focusCell = ref<CellRef | null>(null);
let dragging = false;
const moved = ref(false);
const hoverRow = ref<string | null>(null);

const selRect = computed(() => {
  if (!anchor.value || !focusCell.value) return null;
  const ri = [rowIds.value.indexOf(anchor.value.personId), rowIds.value.indexOf(focusCell.value.personId)];
  if (ri.some(i => i < 0)) return null;
  return {
    r1: Math.min(...ri), r2: Math.max(...ri),
    d1: Math.min(anchor.value.day, focusCell.value.day), d2: Math.max(anchor.value.day, focusCell.value.day),
  };
});
const selCells = computed<CellRef[]>(() => {
  const r = selRect.value;
  if (!r) return [];
  const out: CellRef[] = [];
  for (let i = r.r1; i <= r.r2; i++) for (let d = r.d1; d <= r.d2; d++) out.push({ personId: rowIds.value[i], day: d });
  return out;
});
function isSel(id: string, d: number) {
  const r = selRect.value;
  if (!r) return false;
  const i = rowIds.value.indexOf(id);
  return i >= r.r1 && i <= r.r2 && d >= r.d1 && d <= r.d2;
}

function onDown(e: MouseEvent, id: string, d: number) {
  if (e.button !== 0) return;
  e.preventDefault();
  closeMenus();
  if (e.shiftKey && anchor.value) { focusCell.value = { personId: id, day: d }; return; }
  anchor.value = { personId: id, day: d };
  focusCell.value = { personId: id, day: d };
  dragging = true;
  moved.value = false;
  emit("focus", anchor.value);
}
function onEnter(id: string, d: number) {
  hoverRow.value = id;
  if (!dragging) return;
  if (focusCell.value?.personId !== id || focusCell.value?.day !== d) moved.value = true;
  focusCell.value = { personId: id, day: d };
}
function onUp(e: MouseEvent) {
  if (!dragging) return;
  dragging = false;
  if (!ed.editable.value) {
    if (!moved.value) emit("toast", lockedReason());
    return;
  }
  if (selCells.value.length > 1) {
    batch.value = { x: e.clientX, y: e.clientY };
  } else if (!moved.value && anchor.value) {
    if (!ed.canEditCell(anchor.value.personId, anchor.value.day)) { emit("toast", lockedReason(anchor.value)); return; }
    const td = (e.target as HTMLElement).closest("[data-cell]") as HTMLElement | null;
    if (td) {
      const rc = td.getBoundingClientRect();
      radial.value = { x: rc.left + rc.width / 2, y: rc.top + rc.height / 2 };
    }
  }
}

/** 點了不能編輯的格子時，告訴使用者原因 */
function lockedReason(cell?: CellRef): string {
  const m = ed.month.value;
  if (!m) return "此月份不存在";
  if (props.layer === "pre") {
    if (m.status !== "open") return "預班已凍結，請切換到「排班層」";
    if (cell && ed.prebook.value?.cells[cellKey(cell.personId, cell.day)]?.src === "sys" && !ed.prebook.value?.cells[cellKey(cell.personId, cell.day)]?.auto) return "系統預填的格子，請到「假日與輪值」調整";
    return "只能登記自己的預班";
  }
  if (m.status === "published") {
    if (!props.postEdit) return "此月份已發布：要修改請按上方「修改已發布班表」";
    return "排班鎖不在本機，請先取得排班鎖";
  }
  if (!props.hasLock) return "請先按上方「取得排班鎖」";
  return "此月份目前不可編輯";
}

// ── 選單 ─────────────────────────────────────────────────────
const radial = ref<{ x: number; y: number } | null>(null);
const batch = ref<{ x: number; y: number } | null>(null);
const ctxMenu = ref<{ x: number; y: number; cell: CellRef } | null>(null);
function closeMenus() { radial.value = null; batch.value = null; ctxMenu.value = null; }

const menuCodes = computed(() => {
  // 預班層不提供 8-4 類（系統輪值決定）
  if (props.layer === "pre") return [...store.shifts.filter(s => !s.reducesOff).map(s => s.code), ...CONSTRAINT_MARKS];
  return store.shifts.map(s => s.code);
});
function codeStyle(code: string) {
  const s = sm.value.get(code);
  if (!s) return { backgroundColor: "var(--color-elevated)", color: "var(--color-danger)", border: "1.5px solid var(--color-danger)" };
  const c = desktopShiftColors(s.color, ui.resolvedDark);
  return { backgroundColor: c.bg, color: c.text, border: `1.5px solid ${c.text}` };
}
function radialPos(i: number, total: number) {
  const radius = total > 8 ? 52 : 44;
  const a = (2 * Math.PI * i) / total - Math.PI / 2;
  return { left: `${Math.cos(a) * radius - 18}px`, top: `${Math.sin(a) * radius - 18}px` };
}

const pendingApply = ref<{ cells: CellRef[]; code: string } | null>(null);
function apply(code: string) {
  if (ed.needsReason.value) {
    pendingApply.value = { cells: [...selCells.value], code };
    closeMenus();
    emit("needreason", selCells.value.length);
    return;
  }
  const n = ed.setCells(selCells.value, code, selCells.value.length > 1 ? "批次改格" : "改格");
  if (ed.lastError.value) emit("toast", ed.lastError.value);
  else if (n > 1) emit("toast", `已設定 ${n} 格`);
  closeMenus();
}

function onContext(e: MouseEvent, id: string, d: number) {
  e.preventDefault();
  if (!isSel(id, d)) { anchor.value = { personId: id, day: d }; focusCell.value = { personId: id, day: d }; }
  radial.value = null; batch.value = null;
  ctxMenu.value = { x: Math.min(e.clientX, window.innerWidth - 220), y: Math.min(e.clientY, window.innerHeight - 360), cell: { personId: id, day: d } };
  emit("focus", { personId: id, day: d });
}
function showCellLog() {
  if (ctxMenu.value) emit("showlog", ctxMenu.value.cell);
  closeMenus();
}

/** 發布後修改：填完原因後套用 */
function confirmReason(reason: EditReason | null) {
  const p = pendingApply.value;
  pendingApply.value = null;
  if (!p || !reason) return;
  const n = ed.setCells(p.cells, p.code, p.cells.length > 1 ? "批次改格" : "改格", reason);
  emit("toast", ed.lastError.value || `已修改 ${n} 格，將自動重新發布到手機`);
}
/** 開放預班、系統預填的格子可以「換人」 */
function canPrefillSwap(c: CellRef) {
  const m = ed.month.value;
  const cell = ed.prebook.value?.cells[cellKey(c.personId, c.day)];
  return props.layer === "pre" && m?.status === "open" && useSchedSession().role !== "employee" && cell?.src === "sys" && !cell.auto && !!cell.v;
}
function requestPrefillSwap() {
  if (ctxMenu.value) emit("prefillswap", ctxMenu.value.cell);
  closeMenus();
}
function requestSwap() {
  if (ctxMenu.value) emit("swap", ctxMenu.value.cell);
  closeMenus();
}

// ── 鍵盤 ─────────────────────────────────────────────────────
let clipboard: string[][] | null = null;
function onKey(e: KeyboardEvent) {
  const t = e.target as HTMLElement;
  if (t && (t.tagName === "INPUT" || t.tagName === "SELECT" || t.tagName === "TEXTAREA")) return;
  if (e.ctrlKey && e.key.toLowerCase() === "z" && !e.shiftKey) { e.preventDefault(); ed.undo(); return; }
  if (e.ctrlKey && (e.key.toLowerCase() === "y" || (e.key.toLowerCase() === "z" && e.shiftKey))) { e.preventDefault(); ed.redo(); return; }
  if (!selCells.value.length) return;
  if (e.key === "Escape") { closeMenus(); anchor.value = null; focusCell.value = null; return; }
  if (e.ctrlKey && e.key.toLowerCase() === "c") {
    const r = selRect.value!;
    clipboard = [];
    for (let i = r.r1; i <= r.r2; i++) {
      const line: string[] = [];
      for (let d = r.d1; d <= r.d2; d++) line.push(display(rowIds.value[i], d));
      clipboard.push(line);
    }
    emit("toast", `已複製 ${selCells.value.length} 格`);
    return;
  }
  if (e.ctrlKey && e.key.toLowerCase() === "v") {
    if (!clipboard || !selRect.value) return;
    const r = selRect.value;
    const n = ed.paste({ personId: rowIds.value[r.r1], day: r.d1 }, rowIds.value, clipboard);
    emit("toast", n ? `已貼上 ${n} 格` : ed.lastError.value || "沒有可貼上的格子");
    return;
  }
  if (e.key.startsWith("Arrow") && !e.ctrlKey) {
    e.preventDefault();
    const cur = focusCell.value!;
    let ri = rowIds.value.indexOf(cur.personId), d = cur.day;
    if (e.key === "ArrowUp") ri = Math.max(0, ri - 1);
    if (e.key === "ArrowDown") ri = Math.min(rowIds.value.length - 1, ri + 1);
    if (e.key === "ArrowLeft") d = Math.max(1, d - 1);
    if (e.key === "ArrowRight") d = Math.min(nd.value, d + 1);
    const next = { personId: rowIds.value[ri], day: d };
    focusCell.value = next;
    if (!e.shiftKey) anchor.value = next;
    closeMenus();
    emit("focus", next);
    return;
  }
  if (e.ctrlKey || e.altKey || e.metaKey) return;
  if (e.key === "Delete" || e.key === "Backspace") { e.preventDefault(); apply(""); return; }
  const hit = store.shifts.find(s => s.hotkey && s.hotkey.toLowerCase() === e.key.toLowerCase());
  if (hit) { e.preventDefault(); apply(hit.code); }
}

onMounted(() => {
  window.addEventListener("keydown", onKey);
  document.addEventListener("mouseup", onUp);
});
onUnmounted(() => {
  window.removeEventListener("keydown", onKey);
  document.removeEventListener("mouseup", onUp);
});
watch(() => props.ym, () => { ed.clearHistory(); anchor.value = null; focusCell.value = null; needEdit.value = null; closeMenus(); });

// ── 可休單日微調 ─────────────────────────────────────────────
async function adjustDay(d: number, delta: number) {
  const m = ed.month.value;
  if (!m || m.status === "published") return;
  const v = (m.staffing.dayAdjust[d] ?? 0) + delta;
  if (v === 0) delete m.staffing.dayAdjust[d]; else m.staffing.dayAdjust[d] = v;
  await saveStaffing(m, "可休微調", `${Number(m.ym.slice(4))}/${d} 可休 ${delta > 0 ? "+1" : "−1"}（微調合計 ${v >= 0 ? "+" : ""}${v}）`);
}

/** 單日人力或可休改變後存檔：配額跟著變，排班中同時更新 X，並往後重算交接 */
async function saveStaffing(m: MonthDoc, action: string, detail: string) {
  try {
    if (m.status === "scheduling") {
      const q = computeQuotas({ month: m, holidays: store.holidays, shifts: store.shifts, items: store.quotaItems, cell: cellFnOf(m, store.prebooks[m.ym]) });
      for (const [k, mk] of Object.entries(q.markers)) m.markers[k] = mk;
    }
    await saveMonth(m);
    await appendLog(m.ym, action, detail, actorName());
    const r = await recompute(m.status === "open" ? m.ym : nextYm(m.ym), `${m.ym} ${action}（${detail}）`);
    if (r.notices) emit("toast", `已重算，覆蓋 ${r.notices} 筆預班並通知`);
  } catch (e) {
    emit("toast", `儲存失敗：${(e as Error).message}`);
  }
}

// ── 單日人力 ─────────────────────────────────────────────────
const NEED_KEYS = ["D", "N", "S1"] as const;
const needEdit = ref<{ day: number; x: number; bottom: number; need: Need } | null>(null);
const needTotal = (n?: Need) => n ? n.D + n.N + n.S1 : 0;
const isCnyDay = (d: number) => inCny(store.holidays, dateStr(props.ym, d));
/** 不能改單日人力的原因；空字串＝可以改 */
function needBlocked(d: number): string {
  const m = ed.month.value;
  if (!m || useSchedSession().role === "employee") return "沒有修改權限";
  if (m.status === "published") return "已發布，配額已定案";
  if (m.prefilled === false) return "遠期月份的人力自動沿用，進入近期後才能調整";
  if (m.status === "scheduling" && !props.hasLock) return "要先取得排班鎖";
  if (isCnyDay(d)) return "春節由全外科輪值，不能單獨設定";
  return "";
}
function needTip(d: number): string {
  const n = needs.value[d - 1];
  const own = ed.month.value?.staffing.dayNeed?.[d] ? "（單日設定）" : "";
  return `需 D ${n?.D}、N ${n?.N}、S1 ${n?.S1}${own}\n${needBlocked(d) || "點一下可單獨設定當天人力"}`;
}
function openNeed(e: MouseEvent, d: number) {
  const why = needBlocked(d);
  if (why) { emit("toast", why); return; }
  closeMenus();
  const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
  needEdit.value = {
    day: d, bottom: window.innerHeight - r.top + 6,
    x: Math.max(8, Math.min(r.left + r.width / 2 - 120, window.innerWidth - 256)),
    need: { ...needOf(ed.month.value!, d, store.holidays) },
  };
}
function stepNeed(k: typeof NEED_KEYS[number], delta: number) {
  const n = needEdit.value!.need;
  n[k] = Math.max(0, n[k] + delta);
}
/** 套用前先試算：當日可休與各配額項目總數的變化 */
const needPreview = computed(() => {
  const m = ed.month.value, e = needEdit.value;
  if (!m || !e || !quota.value) return null;
  const draft: MonthDoc = { ...m, staffing: { ...m.staffing } };
  setDayNeed(draft, e.day, e.need, store.holidays);
  const q = computeQuotas({ month: draft, holidays: store.holidays, shifts: store.shifts, items: store.quotaItems, cell: cellFnOf(m, ed.prebook.value) });
  return {
    off: [quota.value.offSlots[e.day - 1], q.offSlots[e.day - 1]],
    totals: items.value.map(it => ({ name: it.name, from: quota.value!.totals[it.id], to: q.totals[it.id] })),
    std: tableNeed(m, e.day, store.holidays),
    staff: staffIds(m, e.day).length,
  };
});
async function applyNeed(reset = false) {
  const m = ed.month.value, e = needEdit.value;
  if (!m || !e) return;
  needEdit.value = null;
  if (needBlocked(e.day)) return;
  const text = (n: Need) => `D ${n.D}、N ${n.N}、S1 ${n.S1}`;
  const before = text(needOf(m, e.day, store.holidays));
  setDayNeed(m, e.day, reset ? null : e.need, store.holidays);
  const after = text(needOf(m, e.day, store.holidays));
  if (before !== after) await saveStaffing(m, "單日人力", `${Number(m.ym.slice(4))}/${e.day} ${before} → ${after}`);
}

/** 滑鼠滾輪左右捲動班表；Shift＋滾輪上下捲動；觸控板的橫向手勢照常 */
function onWheel(e: WheelEvent) {
  const el = gridEl.value;
  if (!el || e.ctrlKey || e.deltaY === 0 || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
  e.preventDefault();
  if (e.shiftKey) el.scrollTop += e.deltaY;
  else el.scrollLeft += e.deltaY;
}

// ── 姓名欄寬度：拖曳右緣調整並記在本機，點兩下恢復預設（隨內容） ──────
const NAME_W_KEY = "sched-name-width";
const NAME_W_MIN = 2.5, NAME_W_MAX = 20;   // rem，跟著字級縮放
const clampNameW = (v: number) => Math.min(NAME_W_MAX, Math.max(NAME_W_MIN, v));
const nameW = ref<number | null>((() => {
  try {
    const v = parseFloat(localStorage.getItem(NAME_W_KEY) ?? "");
    return Number.isFinite(v) ? clampNameW(v) : null;
  } catch { return null; }
})());
function saveNameW() {
  try {
    if (nameW.value === null) localStorage.removeItem(NAME_W_KEY);
    else localStorage.setItem(NAME_W_KEY, String(nameW.value));
  } catch { /* 封鎖儲存時只在本次有效 */ }
}
let nameDrag: { x: number; w: number; rem: number; moved: boolean } | null = null;
function onGripDown(e: PointerEvent) {
  if (e.button !== 0) return;
  const grip = e.currentTarget as HTMLElement;
  grip.setPointerCapture(e.pointerId);
  const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
  nameDrag = { x: e.clientX, w: grip.parentElement!.getBoundingClientRect().width, rem, moved: false };
}
function onGripMove(e: PointerEvent) {
  if (!nameDrag) return;
  const dx = e.clientX - nameDrag.x;
  if (!nameDrag.moved && Math.abs(dx) < 3) return;   // 點兩下時的手震不算拖曳
  nameDrag.moved = true;
  nameW.value = clampNameW((nameDrag.w + dx) / nameDrag.rem);
}
function onGripUp() {
  if (nameDrag?.moved) saveNameW();
  nameDrag = null;
}
function resetNameW() {
  nameW.value = null;
  saveNameW();
}
const GRIP_TIP = "拖曳調整姓名欄寬度，點兩下恢復預設";
/** 欄位縮窄時看不到的旗標與提醒，滑過姓名可看全文 */
const nameTip = (r: RosterEntry) => nameW.value === null ? undefined
  : [personById(r.personId)?.name, r.flags.active ? rowFlags(r) : "非在職", leaveWarn.value.get(r.personId)?.text].filter(Boolean).join("　");

// 供外部（問題清單）跳到某格
const gridEl = ref<HTMLElement | null>(null);
watch([gridEl, () => props.todayDay], ([el, day]) => {
  if (day !== null) {
    el?.querySelector('th[aria-current="date"]')?.scrollIntoView({ block: "nearest", inline: "center" });
  }
}, { flush: "post" });
function goTo(c: CellRef) {
  anchor.value = c; focusCell.value = c;
  nextTick(() => {
    gridEl.value?.querySelector(`[data-cell="${c.personId}|${c.day}"]`)?.scrollIntoView({ block: "nearest", inline: "center" });
  });
}
/** 還原存檔點：回傳變更格數，失敗時回傳錯誤訊息 */
function restoreSnapshot(snap: SnapshotDoc): { n: number; error: string } {
  const n = ed.restoreSnapshot(snap);
  return { n, error: ed.lastError.value };
}
defineExpose({
  goTo, undo: ed.undo, redo: ed.redo, canUndo: ed.canUndo, canRedo: ed.canRedo, undoCount: ed.undoCount, redoCount: ed.redoCount,
  confirmReason, restoreSnapshot,
});

const statusOf = (id: string, itemId: string) => {
  const act = stats.value[id]?.counts[itemId] ?? 0;
  const t = targets.value[id]?.[itemId];
  if (t === undefined) return { text: String(act), cls: "text-fg-secondary" };
  return { text: `${act}/${t}`, cls: act === t ? "text-success" : act > t ? "text-danger" : "text-warning" };
};
</script>

<template>
  <div ref="gridEl" class="h-full overflow-auto select-none" @mouseleave="hoverRow = null" @wheel="onWheel">
    <table v-if="ed.month.value" class="sched-grid text-xs border-separate border-spacing-0"
      :class="{ 'name-fixed': nameW !== null }" :style="nameW !== null ? { '--name-w': `${nameW}rem` } : undefined">
      <thead class="sticky top-0 z-20 bg-surface">
        <tr>
          <th class="name-col sticky left-0 z-30 bg-surface text-left px-2" rowspan="2">
            {{ layer === "pre" ? "預班層" : "排班層" }}
            <div v-if="phaseText" class="phase-text text-2xs font-normal text-muted whitespace-normal" :title="nameW !== null ? phaseText : undefined">{{ phaseText }}（灰底）</div>
            <span class="name-grip" :title="GRIP_TIP" @pointerdown="onGripDown" @pointermove="onGripMove" @pointerup="onGripUp" @pointercancel="onGripUp" @dblclick="resetNameW"></span>
          </th>
          <th v-for="(h, i) in heads" :key="'d' + i" class="w-9 min-w-[2.25rem] font-semibold pt-1"
            :aria-current="i + 1 === todayDay ? 'date' : undefined" :title="i + 1 === todayDay ? '今天' : undefined"
            :class="[
              i + 1 === todayDay ? 'bg-accent/20 text-accent' : h.rest ? 'text-danger' : 'text-fg-secondary',
              dayIssue.has(i + 1) ? (i + 1 === todayDay ? 'underline decoration-danger' : 'bg-danger/10') : '',
              phaseCls(i + 1),
            ]">{{ i + 1 }}</th>
          <th v-for="it in items" :key="it.id" rowspan="2" class="px-1.5 text-muted font-medium whitespace-nowrap">{{ it.name }}</th>
          <th rowspan="2" class="px-1.5 text-muted font-medium">總時</th>
        </tr>
        <tr>
          <th v-for="(h, i) in heads" :key="'w' + i" class="font-normal pb-1 border-b border-hairline leading-tight"
            :class="[h.rest ? 'text-danger' : 'text-muted', i + 1 === todayDay ? 'bg-accent/20' : '', phaseCls(i + 1)]">
            {{ h.dow }}<div class="text-2xs text-accent h-3 overflow-hidden">{{ h.tag }}</div>
          </th>
        </tr>
      </thead>
      <tbody>
        <template v-for="r in rows" :key="r.personId">
        <tr v-if="r.personId === firstNew">
          <td class="name-col sticky left-0 z-10 bg-surface px-2 pt-2 pb-0.5 text-2xs text-accent font-medium border-b border-hairline">新人（獨立排班）</td>
          <td :colspan="days.length + items.length + 1" class="pt-2 pb-0.5 text-2xs text-muted border-b border-hairline">獨立排班期間不計入人力、可休、配額，也不套用檢核規則；指定日期的隔天起併入正式人力</td>
        </tr>
        <tr :class="[hoverRow === r.personId ? 'row-hover' : '', r.flags.active ? '' : 'opacity-40']">
          <td class="name-col sticky left-0 z-10 bg-surface px-2 py-0.5 whitespace-nowrap border-b border-hairline" :title="nameTip(r)">
            <span class="name-grip" :title="GRIP_TIP" @pointerdown="onGripDown" @pointermove="onGripMove" @pointerup="onGripUp" @pointercancel="onGripUp" @dblclick="resetNameW"></span>
            <span class="font-medium text-fg">{{ personById(r.personId)?.name }}</span>
            <span class="ml-1 text-2xs text-muted">{{ r.flags.active ? rowFlags(r) : "非在職" }}</span>
            <span v-if="leaveWarn.get(r.personId)" class="ml-1 text-2xs" :class="leaveWarn.get(r.personId)!.negative ? 'text-danger' : 'text-warning'"
              :title="leaveWarn.get(r.personId)!.title">⚠ {{ leaveWarn.get(r.personId)!.text }}</span>
          </td>
          <td v-for="d in days" :key="d" :data-cell="`${r.personId}|${d}`"
            class="cell h-7 text-center font-semibold border-b border-r border-hairline relative cursor-pointer"
            :class="[
              isSel(r.personId, d) ? 'is-sel' : '',
              issueAt.has(`${r.personId}|${d}`) ? 'is-bad' : '',
              origin(r.personId, d) === 'pre' ? 'is-pre' : '',
              origin(r.personId, d) === 'sys' ? 'is-sys' : '',
              heads[d - 1].rest ? 'is-rest' : '',
              isNewOn(r, d) ? 'is-new' : phaseCls(d),
            ]"
            :style="cellStyle(r.personId, d)"
            :title="issueAt.get(`${r.personId}|${d}`)?.map(i => i.message).join('\n')"
            @mousedown="onDown($event, r.personId, d)" @mouseenter="onEnter(r.personId, d)"
            @contextmenu="onContext($event, r.personId, d)">
            <span :class="isMark(display(r.personId, d)) ? 'text-danger text-2xs' : ''">{{ display(r.personId, d) }}</span>
            <span v-if="markOf(r.personId, d)" class="absolute top-0 right-0.5 text-2xs text-danger leading-none">{{ markOf(r.personId, d) === "勿休" ? "⊘休" : "⊘值" }}</span>
            <span v-if="layer === 'sched' && swapCells.has(`${r.personId}|${d}`)" class="absolute bottom-0 left-0.5 text-2xs leading-none text-warning" title="換班">⇄</span>
            <span v-if="layer === 'pre' && prefillSwapTip.has(`${r.personId}|${d}`)" class="absolute bottom-0 left-0.5 text-2xs leading-none text-accent" :title="prefillSwapTip.get(`${r.personId}|${d}`)">⇄</span>
            <span v-if="excelDiff(r.personId, d)" class="absolute top-0.5 left-0.5 w-1.5 h-1.5 rounded-full bg-accent" :title="excelDiff(r.personId, d)"></span>
            <span v-if="layer === 'sched' && changedCells.has(`${r.personId}|${d}`)" class="absolute top-0.5 left-0.5 w-1.5 h-1.5 rounded-full bg-warning" title="發布後修改過"></span>
          </td>
          <td v-for="it in items" :key="it.id" class="px-1.5 text-center tabular-nums border-b border-hairline" :class="statusOf(r.personId, it.id).cls">
            {{ r.flags.active ? statusOf(r.personId, it.id).text : "" }}
          </td>
          <td class="px-1.5 text-center tabular-nums text-fg-secondary border-b border-hairline">{{ r.flags.active ? stats[r.personId]?.hours : "" }}</td>
        </tr>
        </template>
      </tbody>
      <tfoot class="sticky bottom-0 z-20 bg-surface">
        <tr>
          <td class="name-col sticky left-0 z-30 bg-surface px-2 text-muted border-t border-hairline" title="當天需要的上班人數（D＋N＋S1），點日期可單獨設定">人力</td>
          <td v-for="d in days" :key="d" class="p-0 text-center tabular-nums border-t border-hairline" :class="phaseCls(d)">
            <button class="need-btn" :title="needTip(d)" :aria-label="`${d} 日人力`"
              :class="{ 'is-open': !needBlocked(d), 'is-own': ed.month.value.staffing.dayNeed?.[d] && !isCnyDay(d), 'is-active': needEdit?.day === d }"
              @click="openNeed($event, d)">{{ needTotal(needs[d - 1]) }}</button>
          </td>
        </tr>
        <tr>
          <td class="name-col sticky left-0 z-30 bg-surface px-2 text-muted">可休</td>
          <td v-for="d in days" :key="d" class="text-center tabular-nums group relative"
            :class="[ed.month.value.staffing.dayAdjust[d] ? 'text-accent font-semibold' : 'text-fg-secondary', phaseCls(d)]"
            :title="ed.month.value.staffing.dayAdjust[d] ? `已微調 ${ed.month.value.staffing.dayAdjust[d]}` : '滑到此處可 ±1 微調'">
            {{ quota?.offSlots[d - 1] }}
            <span v-if="ed.month.value.status !== 'published'" class="absolute inset-x-0 -top-3 hidden group-hover:flex justify-center gap-0.5">
              <button class="w-4 h-4 leading-none rounded bg-elevated border border-hairline" @click="adjustDay(d, 1)">+</button>
              <button class="w-4 h-4 leading-none rounded bg-elevated border border-hairline" @click="adjustDay(d, -1)">−</button>
            </span>
          </td>
        </tr>
        <tr>
          <td class="name-col sticky left-0 z-30 bg-surface px-2 text-muted">已休</td>
          <td v-for="d in days" :key="d" class="text-center tabular-nums"
            :class="[dstats[d - 1].off > (quota?.offSlots[d - 1] ?? 0) ? 'text-danger font-semibold' : 'text-fg-secondary', phaseCls(d)]">{{ dstats[d - 1].off }}</td>
        </tr>
        <tr v-for="k in (layer === 'sched' ? (['D', 'N', 'S1'] as const) : [])" :key="k">
          <td class="name-col sticky left-0 z-30 bg-surface px-2 text-muted">{{ k }}</td>
          <td v-for="d in days" :key="d" class="text-center tabular-nums"
            :class="[layer === 'sched' && dstats[d - 1][k] !== needs[d - 1]?.[k] ? 'text-danger font-semibold' : 'text-fg-secondary', phaseCls(d)]"
            :title="`需 ${needs[d - 1]?.[k]}`">{{ dstats[d - 1][k] }}</td>
        </tr>
      </tfoot>
    </table>

    <!-- 單日人力 -->
    <div v-if="needEdit && needPreview" class="fixed inset-0 z-50" @mousedown.self="needEdit = null" @keydown.esc="needEdit = null">
      <div class="absolute w-60 bg-surface border border-hairline rounded-lg shadow-2xl p-3 text-xs text-fg space-y-2" role="dialog" aria-label="單日人力"
        :style="{ left: needEdit.x + 'px', bottom: needEdit.bottom + 'px' }">
        <div class="font-semibold">{{ Number(ym.slice(4)) }}/{{ needEdit.day }}（{{ heads[needEdit.day - 1].dow }}）當天人力</div>
        <div v-for="k in NEED_KEYS" :key="k" class="flex items-center gap-2">
          <span class="w-6 font-medium">{{ k }}</span>
          <button class="w-6 h-6 rounded border border-hairline hover:bg-elevated" :aria-label="`${k} 減 1`" @click="stepNeed(k, -1)">−</button>
          <span class="w-6 text-center tabular-nums font-semibold" :class="needEdit.need[k] !== needPreview.std[k] ? 'text-accent' : ''">{{ needEdit.need[k] }}</span>
          <button class="w-6 h-6 rounded border border-hairline hover:bg-elevated" :aria-label="`${k} 加 1`" @click="stepNeed(k, 1)">+</button>
          <span class="text-muted">人力表 {{ needPreview.std[k] }}</span>
        </div>
        <div class="pt-2 border-t border-hairline text-fg-secondary space-y-0.5 tabular-nums">
          <div>當日可休 {{ needPreview.off[0] }}<b v-if="needPreview.off[0] !== needPreview.off[1]" class="text-accent"> → {{ needPreview.off[1] }}</b></div>
          <div v-for="t in needPreview.totals" :key="t.name">{{ t.name }} 配額總數 {{ t.from }}<b v-if="t.from !== t.to" class="text-accent"> → {{ t.to }}</b></div>
          <div v-if="needTotal(needEdit.need) > needPreview.staff" class="text-danger">超過當天在職人數（{{ needPreview.staff }} 人）</div>
        </div>
        <div class="flex gap-2">
          <button class="px-2.5 py-1 rounded bg-accent text-white" @click="applyNeed()">套用</button>
          <button v-if="ed.month.value?.staffing.dayNeed?.[needEdit.day]" class="px-2 py-1 rounded border border-hairline hover:bg-elevated" @click="applyNeed(true)">恢復人力表</button>
          <button class="ml-auto px-2 py-1 text-muted" @click="needEdit = null">取消</button>
        </div>
      </div>
    </div>

    <!-- 環形選單 -->
    <div v-if="radial" class="fixed inset-0 z-50" @mousedown.self="closeMenus">
      <div class="absolute" :style="{ left: radial.x + 'px', top: radial.y + 'px' }">
        <button v-for="(code, i) in menuCodes" :key="code"
          class="absolute w-9 h-9 rounded-full text-2xs font-bold flex items-center justify-center shadow-lg hover:scale-110 transition-transform"
          :style="{ ...radialPos(i, menuCodes.length), ...codeStyle(code) }" @click="apply(code)">{{ code }}</button>
        <button class="absolute w-8 h-8 rounded-full bg-surface border-2 border-hairline text-muted hover:text-danger hover:border-danger shadow-lg"
          style="left:-16px;top:-16px" title="清除" @click="apply('')">×</button>
      </div>
    </div>

    <!-- 批次選單 -->
    <div v-if="batch" class="fixed z-50" :style="{ left: Math.min(batch.x, 900) + 'px', top: batch.y - 52 + 'px' }">
      <div class="flex items-center gap-1 bg-surface border border-hairline rounded-xl shadow-2xl px-3 py-2">
        <span class="text-xs text-muted pr-1.5 border-r border-hairline">{{ selCells.length }} 格</span>
        <button v-for="code in menuCodes" :key="code" class="text-xs font-bold px-2 py-1 rounded-lg hover:scale-110 transition-transform"
          :style="codeStyle(code)" @click="apply(code)">{{ code }}</button>
        <button class="text-xs px-2 py-1 rounded-lg border border-hairline text-muted hover:text-danger" @click="apply('')">清除</button>
        <button class="text-xs px-1.5 text-muted" @click="closeMenus">✕</button>
      </div>
    </div>

    <!-- 右鍵選單 -->
    <div v-if="ctxMenu" class="fixed inset-0 z-50" @mousedown.self="closeMenus" @contextmenu.prevent="closeMenus">
      <div class="absolute w-52 bg-surface border border-hairline rounded-lg shadow-2xl py-1 text-xs text-fg" :style="{ left: ctxMenu.x + 'px', top: ctxMenu.y + 'px' }">
        <div class="px-3 py-1 text-muted">{{ personById(ctxMenu.cell.personId)?.name }}　{{ Number(ym.slice(4)) }}/{{ ctxMenu.cell.day }}{{ selCells.length > 1 ? `（${selCells.length} 格）` : "" }}</div>
        <template v-if="ed.editable.value">
          <div class="grid grid-cols-5 gap-1 px-2 py-1">
            <button v-for="code in menuCodes" :key="code" class="py-1 rounded text-2xs font-bold" :style="codeStyle(code)" @click="apply(code)">{{ code }}</button>
          </div>
          <button class="w-full text-left px-3 py-1.5 hover:bg-elevated" @click="apply('')">清除</button>
          <button v-if="layer === 'sched' && selCells.length === 1" class="w-full text-left px-3 py-1.5 hover:bg-elevated" @click="requestSwap">建立換班（同日與另一人互換）…</button>
        </template>
        <div v-else class="px-3 py-1.5 text-muted">此月份目前不可編輯</div>
        <button v-if="selCells.length <= 1 && canPrefillSwap(ctxMenu.cell)" class="w-full text-left px-3 py-1.5 hover:bg-elevated" @click="requestPrefillSwap">系統預填換人…</button>
        <button class="w-full text-left px-3 py-1.5 hover:bg-elevated" @click="showCellLog">查看此格紀錄</button>
        <div v-for="i in issueAt.get(`${ctxMenu.cell.personId}|${ctxMenu.cell.day}`) ?? []" :key="i.message" class="px-3 py-1 text-danger">⚠ {{ i.message }}</div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.sched-grid th.name-col { min-width: 8.5rem; }
.sched-grid.name-fixed .name-col { width: var(--name-w); min-width: var(--name-w); max-width: var(--name-w); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sched-grid.name-fixed .phase-text { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.name-grip { position: absolute; top: 0; right: 0; bottom: 0; width: 7px; cursor: col-resize; touch-action: none; border-right: 2px solid transparent; }
.name-grip:hover, .name-grip:active { border-right-color: var(--color-accent); }
th > .name-grip { border-right-color: var(--color-hairline); }
/* 單日人力：可以改的日子做成浮雕按鈕，滑過更凸、按下凹陷；不能改的只顯示平面數字 */
.need-btn { display: block; width: calc(100% - 6px); margin: 3px; padding: 1px 0; border: 1px solid transparent; border-radius: 5px; color: var(--color-fg-secondary); cursor: default; }
.need-btn.is-open {
  --face: color-mix(in srgb, var(--color-accent) 10%, var(--color-surface));
  color: var(--color-fg); font-weight: 600; cursor: pointer;
  border-color: color-mix(in srgb, var(--color-accent) 40%, var(--color-surface));
  background: linear-gradient(color-mix(in srgb, white 35%, var(--face)), var(--face));
  box-shadow: inset 0 1px 0 rgb(255 255 255 / 0.55), inset 0 -2px 0 rgb(0 0 0 / 0.14), 0 1px 2px rgb(0 0 0 / 0.3);
  transition: transform 0.08s, box-shadow 0.08s;
}
:global(:root[data-theme="dark"] .need-btn.is-open) { background: linear-gradient(color-mix(in srgb, white 14%, var(--face)), var(--face)); box-shadow: inset 0 1px 0 rgb(255 255 255 / 0.22), inset 0 -2px 0 rgb(0 0 0 / 0.35), 0 1px 2px rgb(0 0 0 / 0.6); }
.need-btn.is-own { color: var(--color-accent); border-color: var(--color-accent); font-weight: 700; }
.need-btn.is-open:hover, .need-btn.is-open:focus-visible {
  background: linear-gradient(color-mix(in srgb, white 22%, var(--color-accent)), var(--color-accent)); border-color: var(--color-accent); color: #fff;
  transform: translateY(-1px); box-shadow: inset 0 1px 0 rgb(255 255 255 / 0.45), inset 0 -2px 0 rgb(0 0 0 / 0.25), 0 3px 5px rgb(0 0 0 / 0.35);
}
.need-btn.is-open:active, .need-btn.is-open.is-active { background: var(--color-accent); color: #fff; transform: translateY(1px); box-shadow: inset 0 2px 4px rgb(0 0 0 / 0.45); }
.sched-grid td.cell { transition: box-shadow 0.08s; }
.sched-grid td.is-rest:not([style*="background"]) { background: color-mix(in srgb, var(--color-danger) 5%, transparent); }
.sched-grid td.is-pre span:first-child { color: var(--color-danger) !important; }
.sched-grid td.is-new { background-image: repeating-linear-gradient(135deg, transparent 0 4px, color-mix(in srgb, var(--color-accent) 12%, transparent) 4px 5px); }
/* 人力改變：灰色疊在班別底色上，班別顏色仍看得出來 */
.sched-grid .phase { background-image: linear-gradient(var(--phase), var(--phase)); }
.sched-grid .phase-1 { --phase: rgb(110 110 110 / 0.2); }
.sched-grid .phase-2 { --phase: rgb(110 110 110 / 0.32); }
.sched-grid .phase-3 { --phase: rgb(110 110 110 / 0.44); }
.sched-grid td.is-sys { box-shadow: inset 0 0 0 2px color-mix(in srgb, var(--color-muted) 55%, transparent); font-style: italic; }
.sched-grid td.is-bad { box-shadow: inset 0 0 0 2px var(--color-danger); }
.sched-grid td.is-sel { box-shadow: inset 0 0 0 2px var(--color-accent); filter: brightness(1.15); }
.sched-grid tr.row-hover td:first-child { background: color-mix(in srgb, var(--color-accent) 12%, var(--color-surface)); }
.sched-grid tr.row-hover td.cell:not([style*="background"]) { background: color-mix(in srgb, var(--color-accent) 6%, transparent); }
</style>
