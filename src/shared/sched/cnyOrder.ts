/**
 * 春節獨立輪序的編輯工具（純函式）：貼上名單、新人加入、上下移動。
 * 輪序規則本身在 engine/rotation.ts recomputeCny。
 */
import type { CnyDoc, CnyJoin, Person } from "./types";
import { cnyOrderIds } from "./engine/rotation";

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
