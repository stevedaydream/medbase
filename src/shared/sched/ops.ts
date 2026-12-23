/**
 * 排班流程操作（ADR-015）：純函式，回傳要寫回的文件、通知與操作紀錄。
 * 桌機（SQLite）與手機（IndexedDB）各自以 applyPatch 存檔與同步。
 */
import type {
  MonthDoc, PrebookDoc, Duty84Doc, CnyDoc, DebtRec, NoticeItem, RuleParams, EstDoc, Person, LockInfo, RosterEntry,
} from "./types";
import { newId, clone, cellKey, emptyFlags, emptyMonth, CONSTRAINT_MARKS, OPEN_MONTHS, NEAR_MONTHS, isNewOn, carryRoster, BLANK_BY_DAYTYPE } from "./types";
import { nextYm, prevYm, toYm, ymParts, daysIn, dayTypeOf, dateStr, isRegularWeekendDay } from "./calendar";
import { recomputeFrom, startScheduling, cellFnOf, newMonthFrom, type SchedSnapshot, type Notice } from "./engine/prefill";
import { computeQuotas } from "./engine/quota";
import { settleDebts } from "./engine/swaps";
import { mirrorSwapsToCny, unmirrorSwapsFromCny, cnyDiff } from "./cnyOrder";

export interface OpsState extends SchedSnapshot {
  rules: RuleParams;
  debts: DebtRec[];
}

export interface LogOut { scope: string; action: string; detail: string; actor: string }

export interface OpPatch {
  months: MonthDoc[];
  prebooks: PrebookDoc[];
  duty84?: Duty84Doc;
  cny?: CnyDoc;
  debts?: DebtRec[];
  notices: NoticeItem[];      // 新增的通知
  logs: LogOut[];
  ests: EstDoc[];
  warnings: string[];
}

export const emptyPatch = (): OpPatch => ({ months: [], prebooks: [], notices: [], logs: [], ests: [], warnings: [] });

/** 後者覆蓋前者（同月份取後者） */
export function mergePatch(a: OpPatch, b: OpPatch): OpPatch {
  const byYm = <T extends { ym: string }>(x: T[], y: T[]) => [...new Map([...x, ...y].map(d => [d.ym, d])).values()];
  return {
    months: byYm(a.months, b.months), prebooks: byYm(a.prebooks, b.prebooks),
    duty84: b.duty84 ?? a.duty84, cny: b.cny ?? a.cny, debts: b.debts ?? a.debts,
    notices: [...a.notices, ...b.notices], logs: [...a.logs, ...b.logs], ests: byYm(a.ests, b.ests),
    warnings: [...a.warnings, ...b.warnings],
  };
}

/** 將 patch 套到狀態快照（連續操作時使用） */
export function applyToState(s: OpsState, p: OpPatch): OpsState {
  const out = { ...s, months: { ...s.months }, prebooks: { ...s.prebooks } };
  for (const m of p.months) out.months[m.ym] = m;
  for (const pb of p.prebooks) out.prebooks[pb.ym] = pb;
  if (p.duty84) out.duty84 = p.duty84;
  if (p.cny) out.cny = p.cny;
  if (p.debts) out.debts = p.debts;
  return out;
}

const nameFn = (people: Person[]) => (id: string | null | undefined) => people.find(p => p.id === id)?.name ?? "—";
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const md = (ym: string, day: number) => `${ymParts(ym).m}/${day}`;

export function notice(personId: string, text: string, now: string): NoticeItem {
  return { id: newId(), personId, at: now, text, read: false, sent: false };
}

export function buildEst(s: OpsState, m: MonthDoc, now: string): EstDoc {
  const pb = s.prebooks[m.ym];
  const q = computeQuotas({ month: m, holidays: s.holidays, shifts: s.shifts, items: s.quotaItems, cell: cellFnOf(m, pb) });
  const items = s.quotaItems.filter(i => i.enabled);
  return {
    ym: m.ym, status: m.status, offSlots: q.offSlots,
    quotas: m.status === "published" && m.frozenQuotas ? m.frozenQuotas : q.quotas,
    items: items.map(i => ({ id: i.id, name: i.name })), updatedAt: now, prefilled: m.prefilled !== false,
    members: m.roster.filter(r => r.flags.active).map(r => r.personId),
  };
}

/** 開放預班月份中，est 還是舊格式（沒有 members）的重新產生，整月新人才能在手機預班 */
export function staleEsts(s: OpsState, ests: Record<string, EstDoc | undefined>, now: string): EstDoc[] {
  return Object.values(s.months)
    .filter(m => m.status === "open" && !ests[m.ym]?.members)
    .map(m => buildEst(s, m, now));
}

/** 在 patch 補上舊格式 est 的更新（patch 已含該月 est 者不重複） */
export function withStaleEsts(s: OpsState, p: OpPatch, ests: Record<string, EstDoc | undefined>, now: string): OpPatch {
  const done = new Set(p.ests.map(e => e.ym));
  const more = staleEsts(applyToState(s, p), ests, now).filter(e => !done.has(e.ym));
  return more.length ? { ...p, ests: [...p.ests, ...more] } : p;
}

/** 自 from 起往後重算（見 recomputeFrom）；只回傳有變動的文件 */
export function opRecompute(s: OpsState, from: string, reason: string, now: string): OpPatch {
  const p = emptyPatch();
  const r = recomputeFrom(s, from, now, reason);
  const nm = nameFn(s.people);
  for (const [ym, m] of Object.entries(r.months)) if (!same(m, s.months[ym])) p.months.push(m);
  for (const [ym, pb] of Object.entries(r.prebooks)) if (!same(pb, s.prebooks[ym])) p.prebooks.push(pb);
  if (!same(r.duty84, s.duty84)) p.duty84 = r.duty84;
  if (!same(r.cny, s.cny)) p.cny = r.cny;
  p.notices = r.notices.map(n => notice(n.personId, noticeText(n), now));
  p.warnings = r.warnings;
  const next = applyToState(s, p);
  for (const [ym, m] of Object.entries(r.months)) {
    if (ym < from) continue;
    p.ests.push(buildEst(next, m, now));
    if (m.status !== "open") continue;
    const sys = Object.values(r.prebooks[ym]?.cells ?? {}).filter(c => c.src === "sys").length;
    const ns = r.notices.filter(n => n.ym === ym);
    const vs = s.quotaItems.filter(i => i.enabled).map(i => `${i.name}=${nm(m.markers[i.id]?.v)}`).join("、");
    const parts = [`原因：${reason}`, `預填 ${sys} 格`, `餘數起點 V：${vs}`];
    if (ns.length) parts.push(`覆蓋預班 ${ns.length} 筆（${ns.map(n => `${nm(n.personId)} ${n.day} 日 ${n.oldValue}→${n.newValue}`).join("、")}），已通知`);
    const ws = r.warnings.filter(w => w.startsWith(ym)).map(w => w.slice(ym.length + 1));
    if (ws.length) parts.push(`提示：${ws.join("；")}`);
    p.logs.push({ scope: ym, action: "重新計算預填", detail: parts.join("；"), actor: "system" });
  }
  return p;
}

export function noticeText(n: Notice): string {
  return `${md(n.ym, n.day)} 的預班「${n.oldValue}」已改為「${n.newValue}」：${n.reason}`;
}

/** 開始排班（上月未發布需 force） */
export function opStartMonth(s: OpsState, ym: string, force: boolean, actor: string, now: string, keepSchedule = false): OpPatch {
  const r = startScheduling(s, ym, now, { force, keepSchedule });
  if (r.error) throw new Error(r.error);
  const nm = nameFn(s.people);
  const q = computeQuotas({
    month: r.month, holidays: s.holidays, shifts: s.shifts, items: s.quotaItems,
    cell: (id, d) => r.month.schedule[id]?.[d - 1] ?? "",
  });
  const summary = s.quotaItems.filter(i => i.enabled)
    .map(i => `${i.name} 總 ${q.totals[i.id]}（V ${nm(q.markers[i.id]?.v)}→X ${nm(q.markers[i.id]?.x)}）`).join("；");
  let p: OpPatch = { ...emptyPatch(), months: [r.month] };
  p.logs.push({ scope: ym, action: "開始排班", detail: `${force ? "（上月未發布，強制以目前 X 交接）" : ""}${keepSchedule ? "預班凍結，沿用 Excel 上傳的排班" : "預班凍結並帶入排班層"}；${summary}`, actor });
  const next = applyToState(s, p);
  p.ests.push(buildEst(next, r.month, now));
  if (s.months[nextYm(ym)]) p = mergePatch(p, opRecompute(next, nextYm(ym), `${ym} 開始排班`, now));
  return p;
}

/** 發布：配額與 X 定案、換班結算欠班、通知全體（推送手機班表由呼叫端處理） */
export function opPublish(s: OpsState, ym: string, unresolved: number, actor: string, now: string): OpPatch {
  const m0 = s.months[ym];
  if (!m0 || m0.status !== "scheduling") throw new Error("此月份不在排班中");
  const m = clone(m0);
  // 排班習慣：發布時空格補上平日 S1、週六 H3（本月在職、非支援的人；週日／國定假日不補）
  m.blankFilled = [];
  for (const r of m.roster) {
    if (!r.flags.active || r.flags.support) continue;
    const row = (m.schedule[r.personId] ??= []);
    for (let d = 1; d <= daysIn(ym); d++) {
      const v = BLANK_BY_DAYTYPE[dayTypeOf(ym, d, s.holidays)];
      if (!v || row[d - 1]) continue;
      row[d - 1] = v;
      m.blankFilled.push({ personId: r.personId, day: d, v });
    }
  }
  const q = computeQuotas({ month: m, holidays: s.holidays, shifts: s.shifts, items: s.quotaItems, cell: cellFnOf(m, s.prebooks[ym]) });
  m.frozenQuotas = q.quotas;
  m.frozenQuotaExcludesCny = true;
  m.frozenW6ExcludesCny = true;
  m.frozenOffExcludesCny = true;
  for (const [k, mk] of Object.entries(q.markers)) m.markers[k] = mk;
  m.status = "published";
  m.publishedAt = now;
  const debts = settleDebts(s.debts, m, s.quotaItems.filter(i => i.enabled), s.holidays);
  for (const sw of m.swaps ?? []) sw.settled = true;
  let p: OpPatch = { ...emptyPatch(), months: [m], debts };
  const added = debts.length - s.debts.length;
  const nFill = m.blankFilled.length;
  p.logs.push({ scope: ym, action: "發布", detail: `${unresolved ? `仍有 ${unresolved} 項檢核警告（已確認）；` : ""}配額與 X 定案${added > 0 ? `；新增欠班 ${added} 筆` : ""}${nFill ? `；空格補 S1／H3 共 ${nFill} 格` : ""}`, actor });
  p.notices = m.roster.filter(r => r.flags.active).map(r => notice(r.personId, `${ymParts(ym).y}/${ymParts(ym).m} 班表已發布`, now));
  const next = applyToState(s, p);
  p.ests.push(buildEst(next, m, now));
  if (s.months[nextYm(ym)]) p = mergePatch(p, opRecompute(next, nextYm(ym), `${ym} 發布，X 定案`, now));
  return p;
}

export function revertDeadline(m: MonthDoc, rules: RuleParams): number | null {
  if (m.status !== "published" || m.imported || !m.publishedAt) return null;
  return new Date(m.publishedAt).getTime() + rules.revertHours * 3600_000;
}

export function opRevert(s: OpsState, ym: string, actor: string, now: string): OpPatch {
  const m0 = s.months[ym];
  const dl = m0 ? revertDeadline(m0, s.rules) : null;
  if (!dl || new Date(now).getTime() > dl) throw new Error("已超過可退回期限，請改用「修改已發布班表」");
  const nxt = s.months[nextYm(ym)];
  if (nxt && nxt.status !== "open") throw new Error(`${nextYm(ym)} 已開始排班，無法退回`);
  const m = clone(m0);
  m.status = "scheduling";
  m.frozenQuotas = null;
  // 發布時補的空格還原（之後沒被改過的才還原）
  for (const f of m.blankFilled ?? []) {
    const row = m.schedule[f.personId];
    if (row && row[f.day - 1] === f.v) row[f.day - 1] = "";
  }
  delete m.blankFilled;
  const p: OpPatch = { ...emptyPatch(), months: [m] };
  p.logs.push({ scope: ym, action: "退回排班中", detail: "發布後於期限內退回", actor });
  p.ests.push(buildEst(applyToState(s, p), m, now));
  return p;
}

// ── 退回開放預班（ADR-020）───────────────────────────────────────────
/** 開始排班時由預班帶入的值（與 startScheduling 相同規則） */
function prebookSeed(s: OpsState, ym: string, personId: string, day: number): string {
  const v = s.prebooks[ym]?.cells[cellKey(personId, day)]?.v ?? "";
  return (CONSTRAINT_MARKS as readonly string[]).includes(v) ? "" : v;
}

/** 退回會捨棄的排班層修改格數（與預班帶入值不同的格子） */
export function reopenLoss(s: OpsState, ym: string): number {
  const m = s.months[ym];
  if (!m || m.status !== "scheduling") return 0;
  let n = 0;
  for (const r of m.roster) {
    for (let d = 1; d <= daysIn(ym); d++) {
      if ((m.schedule[r.personId]?.[d - 1] ?? "") !== prebookSeed(s, ym, r.personId, d)) n++;
    }
  }
  return n;
}

/**
 * 排班中 → 開放預班：捨棄排班層、V/X 與換班紀錄（預填換人保留，回到預班時的樣子），
 * 通知全體重新開放，並自本月起往後重算預填。下個月已開始排班時不可退回。
 */
export function opReopen(s: OpsState, ym: string, actor: string, now: string): OpPatch {
  const m0 = s.months[ym];
  if (!m0 || m0.status !== "scheduling") throw new Error("此月份不在排班中");
  const nxt = s.months[nextYm(ym)];
  if (nxt && nxt.status !== "open") throw new Error(`${nextYm(ym)} 已開始排班，無法退回`);
  const lost = reopenLoss(s, ym);
  const m = clone(m0);
  m.status = "open";
  m.schedule = {};
  m.origin = {};
  m.markers = {};
  m.swaps = [];
  m.startedAt = null;
  m.frozenQuotas = null;
  let p: OpPatch = { ...emptyPatch(), months: [m] };
  p.logs.push({ scope: ym, action: "退回開放預班", detail: `排班層 ${lost} 格修改已捨棄；預班重新開放`, actor });
  const { y, m: mm } = ymParts(ym);
  p.notices = m.roster.filter(r => r.flags.active).map(r => notice(r.personId, `${y}/${mm} 重新開放預班，可以再修改登記`, now));
  p = mergePatch(p, opRecompute(applyToState(s, p), ym, `${ym} 退回開放預班`, now));
  return p;
}

// ── 自動維持開放範圍（ADR-020）──────────────────────────────────────
/** 以 today 計算開放範圍：下個月起 OPEN_MONTHS 個月，前 NEAR_MONTHS 個月為近期 */
export function monthWindow(today: Date): { near: string[]; far: string[] } {
  const all = Array.from({ length: OPEN_MONTHS }, (_, i) => toYm(today.getFullYear(), today.getMonth() + 2 + i));
  return { near: all.slice(0, NEAR_MONTHS), far: all.slice(NEAR_MONTHS) };
}

/** 遠期月份名單：沿用最近一個已預填月份的名單與人力表，去掉人員主檔已停用的人 */
function syncFar(s: OpsState, m: MonthDoc, tpl: MonthDoc): MonthDoc {
  const out = clone(m);
  const inactive = new Set(s.people.filter(p => !p.active).map(p => p.id));
  out.roster = carryRoster(tpl.roster).filter(r => !inactive.has(r.personId));
  out.staffing.base = clone(tpl.staffing.base);
  return out;
}

/**
 * 補齊開放範圍：建立缺少的月份（遠期，不預填）、遠期名單跟著最近的已預填月份、
 * 進入近期的月份第一次預填（覆蓋員工預約時通知）。沒有任何月份時不動作；無變動時回傳空 patch。
 */
export function opEnsureMonths(s: OpsState, today: Date, actor: string, now: string): OpPatch {
  const yms = Object.keys(s.months).sort();
  if (!yms.length) return emptyPatch();
  const { near, far } = monthWindow(today);
  const nearEnd = near[near.length - 1];
  const end = far[far.length - 1] ?? nearEnd;
  let p = emptyPatch();
  let cur = s;
  const put = (m: MonthDoc, pb?: PrebookDoc) => {
    const q: OpPatch = { ...emptyPatch(), months: [m], prebooks: pb ? [pb] : [] };
    p = mergePatch(p, q);
    cur = applyToState(cur, q);
  };

  const inactive = new Set(s.people.filter(p => !p.active).map(p => p.id));
  const nameOf = (id: string) => s.people.find(x => x.id === id)?.name ?? id;

  // 開放預班中的月份：移除人員主檔已停用（離職／留職停薪）的人；已開始排班、已發布的月份保留歷史不動
  const cleaned: string[] = [];
  for (const ym of yms) {
    const m = cur.months[ym];
    if (m.status !== "open") continue;
    const gone = m.roster.filter(r => inactive.has(r.personId)).map(r => r.personId);
    if (!gone.length) continue;
    const out = clone(m);
    out.roster = m.roster.filter(r => !inactive.has(r.personId));
    for (const id of gone) { delete out.schedule[id]; delete out.origin[id]; }
    put(out);
    p.logs.push({ scope: ym, action: "移除停用人員", detail: gone.map(nameOf).join("、"), actor });
    if (m.prefilled !== false) cleaned.push(ym);
  }

  for (let ym = nextYm(yms[yms.length - 1]); ym <= end; ym = nextYm(ym)) {
    const m = newMonthFrom(cur.months[prevYm(ym)], ym, inactive);
    m.prefilled = false;
    put(m, cur.prebooks[ym] ? undefined : { ym, cells: {} });
    p.logs.push({ scope: ym, action: "自動建立月份", detail: `遠期月份（只開放登記休假），範圍到 ${end}`, actor });
  }

  const entered: string[] = [];
  let tpl: MonthDoc | undefined;
  for (const ym of Object.keys(cur.months).sort()) {
    const m = cur.months[ym];
    if (m.prefilled !== false) { tpl = m; continue; }
    if (m.status !== "open") continue;
    const synced = tpl ? syncFar(cur, m, tpl) : clone(m);
    if (ym <= nearEnd) {
      synced.prefilled = true;
      entered.push(ym);
      put(synced);
      p.logs.push({ scope: ym, action: "進入近期", detail: "開始系統預填（覆蓋到的預約會通知本人）", actor });
      tpl = synced;
    } else if (!same(synced, m)) {
      put(synced);
      p.logs.push({ scope: ym, action: "遠期名單同步", detail: `沿用 ${tpl!.ym} 的人員與人力表`, actor });
    }
  }

  const from = [...entered, ...cleaned].sort()[0];
  if (from) p = mergePatch(p, opRecompute(cur, from, entered.length ? "進入近期，開始預填" : "移除停用人員", now));
  else for (const m of p.months) p.ests.push(buildEst(cur, cur.months[m.ym], now));
  return p;
}

/**
 * 新群組的第一個月份（ADR-025）：下個月、以指定人員為名單、開放預班並預填，
 * 之後的月份交給 opEnsureMonths 自動建立。已有月份時不做事。
 */
export function opFirstMonth(s: OpsState, personIds: string[], today: Date, actor: string, now: string): OpPatch {
  if (Object.keys(s.months).length) return emptyPatch();
  const ym = monthWindow(today).near[0];
  const m = emptyMonth(ym);
  m.roster = personIds.map(personId => ({ personId, flags: emptyFlags() }));
  m.prefilled = true;
  const q: OpPatch = { ...emptyPatch(), months: [m], prebooks: [s.prebooks[ym] ?? { ym, cells: {} }] };
  q.logs.push({ scope: ym, action: "建立第一個月份", detail: `名單 ${personIds.length} 人`, actor });
  // 先建好其餘月份，再自第一個月起整段重算（週末輪序逐月接續）
  let cur = applyToState(s, q);
  const rest = opEnsureMonths(cur, today, actor, now);
  cur = applyToState(cur, rest);
  return mergePatch(mergePatch(q, rest), opRecompute(cur, ym, "建立第一個月份", now));
}

export const isEmptyPatch = (p: OpPatch) =>
  !p.months.length && !p.prebooks.length && !p.notices.length && !p.logs.length && !p.ests.length && !p.duty84 && !p.cny && !p.debts;

/** 同日對調；換到春節輪值的 D／N 時輪值表一起換。req：同一次操作的多天，刪除時一起還原 */
export function opCreateSwap(s: OpsState, ym: string, day: number, a: string, b: string, note: string, actor: string, now: string, req?: string): OpPatch {
  const m = clone(s.months[ym]);
  const nd = daysIn(ym);
  m.schedule[a] ??= Array(nd).fill("");
  m.schedule[b] ??= Array(nd).fill("");
  const aCode = m.schedule[a][day - 1] ?? "", bCode = m.schedule[b][day - 1] ?? "";
  m.schedule[a][day - 1] = bCode;
  m.schedule[b][day - 1] = aCode;
  const rec = { id: newId(), day, a, b, aCode, bCode, at: now, by: actor, note, settled: m.status === "published", ...(req ? { req } : {}) };
  (m.swaps ??= []).push(rec);
  const nm = nameFn(s.people);
  const p: OpPatch = { ...emptyPatch(), months: [m] };
  const cny = mirrorSwapsToCny(s.cny, ym, [rec], actor, now, note);
  if (cny) p.cny = cny;
  // 發布後的換班不會再經過發布結算，當下就結算欠班
  if (rec.settled) p.debts = settleDebts(s.debts, { ...m, swaps: [{ ...rec, settled: false }] }, s.quotaItems.filter(i => i.enabled), s.holidays);
  p.logs.push({ scope: ym, action: "換班", detail: `${nm(a)} ${md(ym, day)} ${aCode || "空白"} ↔ ${nm(b)} ${bCode || "空白"}${note ? `（${note}）` : ""}`, actor });
  if (m.status === "published") {
    p.notices.push(notice(a, `${md(ym, day)} 你的班 ${aCode || "空白"}→${bCode || "空白"}（與 ${nm(b)} 換班）`, now));
    p.notices.push(notice(b, `${md(ym, day)} 你的班 ${bCode || "空白"}→${aCode || "空白"}（與 ${nm(a)} 換班）`, now));
  }
  return p;
}

export function opDeleteSwap(s: OpsState, ym: string, id: string, actor: string): OpPatch {
  const m = clone(s.months[ym]);
  const sw = m?.swaps?.find(x => x.id === id);
  if (!m || !sw) return emptyPatch();
  // 員工換班：同一張申請一起還原
  const gone = sw.req ? m.swaps!.filter(x => x.req === sw.req) : [sw];
  const undone: typeof gone = [];
  for (const g of gone) {
    if ((m.schedule[g.a]?.[g.day - 1] ?? "") === g.bCode && (m.schedule[g.b]?.[g.day - 1] ?? "") === g.aCode) {
      m.schedule[g.a][g.day - 1] = g.aCode;
      m.schedule[g.b][g.day - 1] = g.bCode;
      undone.push(g);
    }
  }
  m.swaps = m.swaps!.filter(x => !gone.includes(x));
  const nm = nameFn(s.people);
  const p: OpPatch = { ...emptyPatch(), months: [m], logs: [{ scope: ym, action: "刪除換班", detail: `${nm(sw.a)} ↔ ${nm(sw.b)} ${gone.map(g => md(ym, g.day)).join("、")}`, actor }] };
  const cny = unmirrorSwapsFromCny(s.cny, ym, undone);
  if (cny) p.cny = cny;
  // 已結算欠班的換班（發布後）：反向結算抵銷
  const back = gone.filter(g => g.settled).map(g => ({ ...g, aCode: g.bCode, bCode: g.aCode, settled: false }));
  if (back.length) p.debts = settleDebts(s.debts, { ...m, swaps: back }, s.quotaItems.filter(i => i.enabled), s.holidays);
  return p;
}

export function opSettleDebt(s: OpsState, id: string, note: string, actor: string, now: string): OpPatch {
  const debts = clone(s.debts);
  const d = debts.find(x => x.id === id);
  if (!d) return emptyPatch();
  d.settledAt = now;
  d.note = note || "手動平帳";
  const nm = nameFn(s.people);
  return { ...emptyPatch(), debts, logs: [{ scope: "global", action: "欠班平帳", detail: `${nm(d.from)} 欠 ${nm(d.to)} ${d.item}×${d.qty}：${d.note}`, actor }] };
}

/** 格子異動的通知：發布後修改、代改別人的預班 */
export function cellChangeNotices(
  kind: "published" | "prebook", ym: string, changes: { personId: string; day: number; from: string; to: string }[],
  actorPersonId: string | null, reason: string, now: string,
): NoticeItem[] {
  return changes
    .filter(c => c.personId !== actorPersonId)
    .map(c => notice(c.personId, kind === "published"
      ? `${md(ym, c.day)} 你的班 ${c.from || "空白"}→${c.to || "空白"}：${reason}`
      : `${md(ym, c.day)} 你的預班被排班者改為「${c.to || "空白"}」（原為「${c.from || "空白"}」）`, now));
}

// ── 排班鎖與其他共用小工具 ──────────────────────────────────────────────
export const LOCK_STALE_HOURS = 12;

/** 能否取得排班鎖：自己持有、無人持有、逾時或強制接手 */
export function lockDecision(cur: LockInfo | null, machine: string, nowMs: number, force: boolean): { ok: boolean; takeover: boolean; stale: boolean } {
  if (!cur || cur.machine === machine) return { ok: true, takeover: false, stale: false };
  const stale = nowMs - new Date(cur.at).getTime() > LOCK_STALE_HOURS * 3600_000;
  return { ok: stale || force, takeover: stale || force, stale };
}

/** 春節輪值表只有 super 能寫：非 super 換班時班表照換，輪值表改由通知請 super 更新 */
export function cnyByNotice(s: OpsState, p: OpPatch, now: string): OpPatch {
  if (!p.cny) return p;
  const nm = nameFn(s.people);
  const text = cnyDiff(s.cny.log, p.cny.log).map(c => `${c.date.slice(5).replace("-", "/")} ${c.code} ${nm(c.from)} → ${nm(c.to)}`).join("、");
  const { cny: _c, ...rest } = p;
  if (!text) return rest;
  const supers = s.people.filter(x => x.active && x.role === "super");
  return { ...rest, notices: [...p.notices, ...supers.map(x => notice(x.id, `班表已換班：${text}，請到過年輪值表同步更新`, now))] };
}

/** 配額目標（已發布用定案值）；換班不改配額，只在發布時記欠班 */
export function monthTargets(s: OpsState, m: MonthDoc): Record<string, Record<string, number>> {
  return m.status === "published" && m.frozenQuotas
    ? m.frozenQuotas
    : computeQuotas({ month: m, holidays: s.holidays, shifts: s.shifts, items: s.quotaItems, cell: cellFnOf(m, s.prebooks[m.ym]) }).quotas;
}

/** 發布到手機的列（姓名＋每日班別） */
export function publishRows(m: MonthDoc, people: Person[]): { name: string; days: string[] }[] {
  return m.roster.filter(r => r.flags.active).map(r => ({
    name: people.find(p => p.id === r.personId)?.name ?? "?",
    days: Array.from({ length: daysIn(m.ym) }, (_, i) => m.schedule[r.personId]?.[i] ?? ""),
  }));
}

// ── 格子編輯（手機排班者用；桌機由 useGridEditor 處理）────────────────
export interface CellEdit { personId: string; day: number; value: string }
export interface EditOpts {
  actor: string;
  actorPersonId: string | null;
  actorHis: string;
  now: string;
  reason?: { text: string; approved: boolean };
}

/**
 * pre：改預班（系統預填不可改；覆蓋他人會通知）；sched：改排班層
 * （已發布需原因、寫異動紀錄並通知；排班中更新 X，X 變動時往後重算）。
 */
export function opEditCells(s: OpsState, ym: string, layer: "pre" | "sched", edits: CellEdit[], o: EditOpts): OpPatch {
  const nm = nameFn(s.people);
  const m0 = s.months[ym];
  if (!m0) throw new Error("月份不存在");
  const marks = ["勿休", "勿值"];
  const changes: { personId: string; day: number; from: string; to: string }[] = [];
  let p = emptyPatch();

  if (layer === "pre") {
    if (m0.status !== "open") throw new Error("這個月份的預班已凍結");
    const pb = clone(s.prebooks[ym] ?? { ym, cells: {} });
    // 遠期月份只能登記休假類與限制註記（ADR-020）
    const farOk = (v: string) => !v || (CONSTRAINT_MARKS as readonly string[]).includes(v) || !!s.shifts.find(x => x.code === v)?.takesOff;
    if (m0.prefilled === false && edits.some(e => !farOk(e.value))) throw new Error("遠期月份只能登記休假");
    for (const e of edits) {
      const k = cellKeyOf(e.personId, e.day);
      const cur = pb.cells[k];
      if (cur?.src === "sys" && cur.v && !cur.auto) continue;
      const from = cur?.v ?? "";
      if (from === e.value) continue;
      pb.cells[k] = { v: e.value || null, src: "emp", by: o.actorHis || o.actor, at: o.now };
      changes.push({ personId: e.personId, day: e.day, from, to: e.value });
    }
    if (!changes.length) return p;
    p.prebooks.push(pb);
    p.notices.push(...cellChangeNotices("prebook", ym, changes, o.actorPersonId, "", o.now));
    p.logs.push({ scope: ym, action: "預班改格", detail: describeChanges(ym, changes, nm), actor: o.actor });
    return p;
  }

  if (m0.status === "open") throw new Error("尚未開始排班");
  if (m0.status === "published" && !o.reason?.text.trim()) throw new Error("修改已發布班表必須填寫原因");
  const m = clone(m0);
  const nd = daysIn(ym);
  for (const e of edits) {
    if (marks.includes(e.value)) continue;
    m.schedule[e.personId] ??= Array(nd).fill("");
    m.origin[e.personId] ??= Array(nd).fill("");
    const from = m.schedule[e.personId][e.day - 1] ?? "";
    if (from === e.value) continue;
    m.schedule[e.personId][e.day - 1] = e.value;
    m.origin[e.personId][e.day - 1] = "";
    changes.push({ personId: e.personId, day: e.day, from, to: e.value });
  }
  if (!changes.length) return p;
  if (m.status === "published") {
    const r = o.reason!;
    (m.changeLog ??= []).push(...changes.map(c => ({ at: o.now, by: o.actor, personId: c.personId, day: c.day, from: c.from, to: c.to, reason: r.text.trim(), approved: r.approved })));
    p.months.push(m);
    p.notices.push(...cellChangeNotices("published", ym, changes, o.actorPersonId, r.text.trim(), o.now));
    p.logs.push({ scope: ym, action: "發布後修改", detail: `${describeChanges(ym, changes, nm)}；原因：${r.text.trim()}${r.approved ? "（核准偏離）" : ""}`, actor: o.actor });
    return p;
  }
  const beforeX = JSON.stringify(Object.fromEntries(Object.entries(m.markers).map(([k, v]) => [k, v.x])));
  const q = computeQuotas({ month: m, holidays: s.holidays, shifts: s.shifts, items: s.quotaItems, cell: cellFnOf(m, s.prebooks[ym]) });
  for (const [k, mk] of Object.entries(q.markers)) m.markers[k] = mk;
  p.months.push(m);
  p.logs.push({ scope: ym, action: edits.length > 1 ? "排班批次改格" : "排班改格", detail: describeChanges(ym, changes, nm), actor: o.actor });
  const afterX = JSON.stringify(Object.fromEntries(Object.entries(m.markers).map(([k, v]) => [k, v.x])));
  if (beforeX !== afterX && s.months[nextYm(ym)]) p = mergePatch(p, opRecompute(applyToState(s, p), nextYm(ym), `${ym} 配額 X 變動`, o.now));
  return p;
}

const cellKeyOf = (personId: string, day: number) => `${personId}|${day}`;

function describeChanges(ym: string, changes: { personId: string; day: number; from: string; to: string }[], nm: (id: string) => string): string {
  const items = changes.slice(0, 6).map(c => `${nm(c.personId)} ${md(ym, c.day)} ${c.from || "空白"}→${c.to || "空白"}`);
  return (changes.length > 6 ? `共 ${changes.length} 格：` : "") + items.join("、") + (changes.length > 6 ? "…" : "");
}

// ── 預填換人（開放預班）───────────────────────────────────────────────
/** 可接手的人：名單上的在職者（不擋，只列出注意事項）；新人獨立排班期間只能與同為新人者互換 */
export function prefillSwapCandidates(m: MonthDoc, _code: string, from: string, _shifts?: unknown, days: number[] = []): string[] {
  const fr = m.roster.find(r => r.personId === from);
  return m.roster.filter(r => r.personId !== from && r.flags.active && newSideMatch(fr, r, days)).map(r => r.personId);
}

/** 換班的兩人在這些日子是否同屬新人獨立排班（或同屬正式人力）；沒給日期時以整月判斷 */
export function newSideMatch(a: RosterEntry | undefined, b: RosterEntry | undefined, days: number[]): boolean {
  if (!days.length) return !!a?.flags.noStaff === !!b?.flags.noStaff;
  return days.every(d => isNewOn(a, d) === isNewOn(b, d));
}

/** 換人的注意事項：旗標排除、當天已有系統預填（只記錄，不阻擋） */
export function prefillSwapCautions(s: OpsState, ym: string, to: string, cells: { day: number; code: string }[]): string[] {
  const out: string[] = [];
  const f = s.months[ym]?.roster.find(r => r.personId === to)?.flags;
  const cat = s.shifts.find(x => x.code === cells[0]?.code)?.category;
  if (f && cat === "N" && f.noN) out.push("設定不排 N");
  if (f && cat === "N" && f.nightTransfer) out.push("設定夜班配額轉出");
  if (f && cat === "D" && f.noD) out.push("設定不排 D");
  for (const c of cells) {
    const busy = s.prebooks[ym]?.cells[`${to}|${c.day}`];
    if (busy?.src === "sys" && busy.v && !busy.auto) out.push(`${md(ym, c.day)} 已有系統預填 ${busy.v}`);
  }
  return out;
}

/** 週末 N 連值：選到其中一天時，把同一人、同一個週末另一天的 N 一起換 */
export function prefillSwapCells(s: OpsState, ym: string, personId: string, day: number): { day: number; code: string }[] {
  const pb = s.prebooks[ym];
  const code = pb?.cells[`${personId}|${day}`]?.v ?? "";
  if (!code) return [];
  const cells = [{ day, code }];
  const dw = new Date(Number(ym.slice(0, 4)), Number(ym.slice(4)) - 1, day).getDay();
  const other = dw === 6 ? day + 1 : dw === 0 ? day - 1 : 0;
  const oc = other >= 1 && other <= daysIn(ym) ? pb?.cells[`${personId}|${other}`] : undefined;
  if (code === "N" && oc?.src === "sys" && !oc.auto && oc.v === "N"
    && isRegularWeekendDay(s.holidays, dateStr(ym, day))
    && isRegularWeekendDay(s.holidays, dateStr(ym, other))) cells.push({ day: other, code: "N" });
  return cells.sort((a, b) => a.day - b.day);
}

export function opAddPrefillSwap(
  s: OpsState, ym: string, from: string, to: string, cells: { day: number; code: string }[], note: string, actor: string, now: string,
): OpPatch {
  const m0 = s.months[ym];
  if (!m0 || m0.status !== "open") throw new Error("只有開放預班的月份可以預填換人");
  if (!cells.length) throw new Error("沒有可換的格子");
  const fr = m0.roster.find(r => r.personId === from), tr = m0.roster.find(r => r.personId === to);
  if (!newSideMatch(fr, tr, cells.map(c => c.day))) throw new Error("新人獨立排班期間，不能與正式人員換班");
  const cautions = prefillSwapCautions(s, ym, to, cells);
  const fullNote = [note, ...cautions.map(c => `注意：${c}`)].filter(Boolean).join("；");
  const m = clone(m0);
  const group = newId();
  m.prefillSwaps = [
    ...(m.prefillSwaps ?? []).filter(x => !(x.from === from && cells.some(c => c.day === x.day && c.code === x.code))),
    ...cells.map(c => ({ id: newId(), group, day: c.day, code: c.code, from, to, at: now, by: actor, note: fullNote })),
  ];
  const nm = nameFn(s.people);
  const when = cells.map(c => md(ym, c.day)).join("、");
  let p: OpPatch = { ...emptyPatch(), months: [m] };
  p.logs.push({ scope: ym, action: "預填換人", detail: `${when} ${cells[0].code}：${nm(from)} → ${nm(to)}${fullNote ? `（${fullNote}）` : ""}`, actor });
  p.notices.push(notice(to, `${when} 的 ${cells[0].code} 改由你代 ${nm(from)} 上${note ? `（${note}）` : ""}`, now));
  p.notices.push(notice(from, `${when} 的 ${cells[0].code} 已由 ${nm(to)} 代上（配額不變）`, now));
  p = mergePatch(p, opRecompute(applyToState(s, p), ym, `預填換人（${when}）`, now));
  return p;
}

export function opRemovePrefillSwap(s: OpsState, ym: string, group: string, actor: string, now: string): OpPatch {
  const m0 = s.months[ym];
  if (!m0 || m0.status !== "open") throw new Error("只有開放預班的月份可以取消預填換人");
  const gone = (m0.prefillSwaps ?? []).filter(x => x.group === group);
  if (!gone.length) return emptyPatch();
  const m = clone(m0);
  m.prefillSwaps = (m.prefillSwaps ?? []).filter(x => x.group !== group);
  const nm = nameFn(s.people);
  const when = gone.map(c => md(ym, c.day)).join("、");
  let p: OpPatch = { ...emptyPatch(), months: [m] };
  p.logs.push({ scope: ym, action: "取消預填換人", detail: `${when} ${gone[0].code}：還給 ${nm(gone[0].from)}（原由 ${nm(gone[0].to)} 代）`, actor });
  p.notices.push(notice(gone[0].to, `${when} 的 ${gone[0].code} 已取消由你代班`, now));
  p = mergePatch(p, opRecompute(applyToState(s, p), ym, `取消預填換人（${when}）`, now));
  return p;
}
