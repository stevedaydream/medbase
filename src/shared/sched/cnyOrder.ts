/**
 * 春節獨立輪序的編輯工具（純函式）：貼上名單、新人加入、上下移動、換班。
 * 輪序規則本身在 engine/rotation.ts recomputeCny。
 */
import type { CnyDoc, CnyJoin, CnySwap, Person, SwapRec } from "./types";
import { newId } from "./types";
import { dateStr } from "./calendar";
import { cnyOrderIds, applyCnySwaps, replayCnySwaps } from "./engine/rotation";

const norm = (s: string) => s.replace(/\s+/g, "");

/**
 * 每行一人：可帶序號（「1 鄭惠萍」「1.鄭惠萍」）與「(2028需值班)」標記。
 * 標記的人：該年起才值班、那年第一天先起輪（與「隔年第一個輪」相同）。
 */
export function parseCnyOrderText(text: string, people: Person[]): { order: string[]; join: Record<string, CnyJoin>; unknown: string[] } {
  const byName = new Map(people.map(p => [norm(p.name), p.id]));
  const order: string[] = [];
  const join: Record<string, CnyJoin> = {};
  const unknown: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    let line = raw.trim();
    if (!line) continue;
    const y = line.match(/[(（]\s*(\d{4})\s*年?\s*需?值班\s*[)）]/);
    if (y) line = line.replace(y[0], "");
    line = norm(line.replace(/^\d+[.、)\s]*/, ""));
    // 標記單獨一行（從表格複製時常換行）：套到上一個人
    if (!line) { if (y && order.length) join[order[order.length - 1]] = { year: y[1], lead: true }; continue; }
    const id = byName.get(line);
    if (!id) { unknown.push(line); continue; }
    if (order.includes(id)) continue;
    order.push(id);
    if (y) join[id] = { year: y[1], lead: true };
  }
  return { order, join, unknown };
}

/** 新人加入輪序：bottom＝排最下面（year 起值班）；lead＝排最下面並在 year 那年第一天先起輪 */
export function addCnyNewcomer(cny: CnyDoc, people: Person[], id: string, year: string, mode: "bottom" | "lead"): CnyDoc {
  const order = cnyOrderIds(cny, people).filter(x => x !== id);
  order.push(id);
  return { ...cny, order, join: { ...(cny.join ?? {}), [id]: { year, lead: mode === "lead" } } };
}

export function moveCny(cny: CnyDoc, people: Person[], id: string, delta: number): CnyDoc {
  const order = cnyOrderIds(cny, people);
  const i = order.indexOf(id), j = i + delta;
  if (i < 0 || j < 0 || j >= order.length) return cny;
  [order[i], order[j]] = [order[j], order[i]];
  return { ...cny, order };
}

export function removeCny(cny: CnyDoc, people: Person[], id: string): CnyDoc {
  const join = { ...(cny.join ?? {}) };
  delete join[id];
  return { ...cny, order: cnyOrderIds(cny, people).filter(x => x !== id), join };
}

/** 新人預設加入的年度：今天之後最近一次春節區間的年度，沒有時用明年 */
export function nextCnyYear(cnyRanges: { from: string }[], today: string): string {
  const r = [...cnyRanges].sort((a, b) => a.from.localeCompare(b.from)).find(x => x.from >= today);
  return r ? r.from.slice(0, 4) : String(Number(today.slice(0, 4)) + 1);
}

// ── 換班（super）──────────────────────────────────────────────────────
export interface CnySwapCell { date: string; code: "D" | "N"; from: string; to: string }

/**
 * 加一組換班：給別人上＝一格；互換＝兩格（各給對方）。依目前輪值表檢查：那格要是 from、
 * 換完同一天 D 與 N 不能同一人。回傳的 log 已套用，不必等重算就能顯示。
 */
export function addCnySwap(cny: CnyDoc, cells: CnySwapCell[], by: string, now: string, note = ""): CnyDoc {
  if (!cells.length) throw new Error("沒有要換的班");
  const byDate = new Map(cny.log.map(e => [e.date, e]));
  for (const c of cells) {
    if (c.from === c.to) throw new Error("不能換給同一個人");
    if (byDate.get(c.date)?.[c.code] !== c.from) throw new Error(`${md(c.date)} 的 ${c.code} 不是這個人，請重新整理後再試`);
  }
  const group = newId();
  const swaps: CnySwap[] = [
    ...(cny.swaps ?? []),
    ...cells.map(c => ({ id: newId(), group, ...c, at: now, by, ...(note ? { note } : {}) })),
  ];
  const log = applyCnySwaps(cny.log, swaps);
  for (const e of log) if (e.D && e.D === e.N) throw new Error(`${md(e.date)} 會變成同一個人上 D 和 N`);
  return { ...cny, swaps, log };
}

/** 取消一組換班（互換的兩筆一起還原） */
export function removeCnySwap(cny: CnyDoc, group: string): CnyDoc {
  const swaps = (cny.swaps ?? []).filter(s => s.group !== group);
  return { ...cny, swaps, log: applyCnySwaps(cny.log, swaps) };
}

/** 換班目前是否生效（輪序改過、那格已不是 from 時失效） */
export function cnySwapActive(cny: CnyDoc, s: CnySwap): boolean {
  return replayCnySwaps(cny.log, cny.swaps ?? []).applied.has(s.id);
}

// ── 班表換班 → 春節輪值（雙向同步，另一個方向在 cnySync.ts）────────────
type DaySwap = Pick<SwapRec, "day" | "a" | "b" | "aCode" | "bCode">;

/** 一筆同日對調中屬於春節輪值的格子（那天那班目前就是交出去的人） */
function cnyCellsOf(ym: string, r: DaySwap): CnySwapCell[] {
  const date = dateStr(ym, r.day);
  return ([[r.aCode, r.a, r.b], [r.bCode, r.b, r.a]] as const)
    .flatMap(([code, from, to]) => code === "D" || code === "N" ? [{ date, code, from, to }] : []);
}

/** 班表換班換到春節的 D／N 時，輪值表跟著換；沒有相關的格子（或輪值表已先換好）回傳 null */
export function mirrorSwapsToCny(cny: CnyDoc, ym: string, recs: DaySwap[], by: string, now: string, note = ""): CnyDoc | null {
  const byDate = new Map(cny.log.map(e => [e.date, e]));
  const cells = recs.flatMap(r => cnyCellsOf(ym, r)).filter(c => byDate.get(c.date)?.[c.code] === c.from);
  if (!cells.length) return null;
  const group = newId();
  const swaps: CnySwap[] = [...(cny.swaps ?? []), ...cells.map(c => ({ id: newId(), group, ...c, at: now, by, ...(note ? { note } : {}) }))];
  return { ...cny, swaps, log: applyCnySwaps(cny.log, swaps) };
}

/** 班表換班還原時，把輪值表上對應的換班一起拿掉；沒有對應的回傳 null */
export function unmirrorSwapsFromCny(cny: CnyDoc, ym: string, recs: DaySwap[]): CnyDoc | null {
  const drop = new Set<string>();
  for (const c of recs.flatMap(r => cnyCellsOf(ym, r))) {
    if (cny.log.find(e => e.date === c.date)?.[c.code] !== c.to) continue;
    const hit = [...(cny.swaps ?? [])].sort((x, y) => y.at.localeCompare(x.at))
      .find(x => !drop.has(x.id) && x.date === c.date && x.code === c.code && x.from === c.from && x.to === c.to);
    if (hit) drop.add(hit.id);
  }
  if (!drop.size) return null;
  const swaps = (cny.swaps ?? []).filter(x => !drop.has(x.id));
  return { ...cny, swaps, log: applyCnySwaps(cny.log, swaps) };
}

/** 兩份輪值表之間換了人的格子 */
export function cnyDiff(before: CnyDoc["log"], after: CnyDoc["log"]): CnySwapCell[] {
  const old = new Map(before.map(e => [e.date, e]));
  return after.flatMap(e => (["D", "N"] as const).flatMap(code => {
    const from = old.get(e.date)?.[code], to = e[code];
    return from && to && from !== to ? [{ date: e.date, code, from, to }] : [];
  }));
}

/** 換班通知文字：給接班的人與原本的人 */
export function cnySwapNotices(cells: CnySwapCell[], name: (id: string) => string): { personId: string; text: string }[] {
  const out: { personId: string; text: string }[] = [];
  for (const c of cells) {
    out.push({ personId: c.to, text: `過年 ${md(c.date)} 的 ${c.code} 改由你上（原 ${name(c.from)}）` });
    out.push({ personId: c.from, text: `過年 ${md(c.date)} 的 ${c.code} 已改由 ${name(c.to)} 上` });
  }
  return out;
}

const md = (d: string) => `${Number(d.slice(5, 7))}/${Number(d.slice(8))}`;
