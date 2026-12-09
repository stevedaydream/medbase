/**
 * 春節獨立輪序的編輯工具（純函式）：貼上名單、新人加入、上下移動、換班。
 * 輪序規則本身在 engine/rotation.ts recomputeCny。
 */
import type { CnyDoc, CnyJoin, CnySwap, Person } from "./types";
import { newId } from "./types";
import { cnyOrderIds, applyCnySwaps } from "./engine/rotation";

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
  const e = cny.log.find(x => x.date === s.date);
  return !!e && e[s.code] === s.to && e.orig?.[s.code] === s.from;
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
