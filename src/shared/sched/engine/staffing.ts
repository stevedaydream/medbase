/**
 * 每日人力與可休人數（覆蓋順序：日類型人力表 → 日期區段 → 單日人力；可休另加單日微調）。
 * Excel 對照：第 18 列「放假人數」公式。
 */
import { isNewOn, type CnyDoc, type MonthDoc, type Need, type HolidayDoc, type ShiftDef } from "../types";
import { dayTypeOf, dateStr, inCny, daysIn } from "../calendar";

/** 取某格的班別（排班層或預班層，由呼叫端決定） */
export type CellFn = (personId: string, day: number) => string;

export const CNY_NEED: Need = { D: 1, N: 1, S1: 0 };

export function needOf(m: MonthDoc, day: number, h: HolidayDoc, cnyLog?: CnyDoc["log"]): Need {
  const date = dateStr(m.ym, day);
  if (inCny(h, date)) {
    if (!cnyLog) return CNY_NEED;
    const assign = cnyLog.find(entry => entry.date === date);
    const inGroup = (id: string | null | undefined) =>
      m.roster.some(r => r.personId === id && r.flags.active && !isNewOn(r, day));
    return { D: Number(inGroup(assign?.D)), N: Number(inGroup(assign?.N)), S1: 0 };
  }
  return m.staffing.dayNeed?.[day] ?? tableNeed(m, day, h);
}

/** 人力表（含日期區段）算出的當日人力，不含單日人力 */
export function tableNeed(m: MonthDoc, day: number, h: HolidayDoc): Need {
  const range = [...m.staffing.ranges].reverse().find(r => day >= r.from && day <= r.to);
  return (range?.table ?? m.staffing.base)[dayTypeOf(m.ym, day, h)];
}

/** 設定單日人力；null 或與人力表相同時恢復成依人力表。春節輪值日由全外科輪值決定，不能設定 */
export function setDayNeed(m: MonthDoc, day: number, need: Need | null, h: HolidayDoc): void {
  if (inCny(h, dateStr(m.ym, day))) return;
  const std = tableNeed(m, day, h);
  const all = { ...m.staffing.dayNeed };
  if (!need || (need.D === std.D && need.N === std.N && need.S1 === std.S1)) delete all[day];
  else all[day] = { D: need.D, N: need.N, S1: need.S1 };
  if (Object.keys(all).length) m.staffing.dayNeed = all; else delete m.staffing.dayNeed;
}

/**
 * 月中人力改變（新人併入、人力區段）：每天的階段，0＝月初，之後每遇到新的組合加一。
 * 畫面用不同深淺的灰底標示；單日人力與單日微調不算。
 */
export function staffPhases(m: MonthDoc): { level: number; count: number }[] {
  const seen: string[] = [];
  return Array.from({ length: daysIn(m.ym) }, (_, i) => {
    const day = i + 1, count = staffIds(m, day).length;
    const range = [...m.staffing.ranges].reverse().find(r => day >= r.from && day <= r.to);
    const key = `${count}|${JSON.stringify(range?.table ?? m.staffing.base)}`;
    if (!seen.includes(key)) seen.push(key);
    return { level: seen.indexOf(key), count };
  });
}

/** 人力改變的說明，例：「15 日起人力 9 → 10 人」；整月不變時為空 */
export function staffPhaseText(phases: { level: number; count: number }[]): string {
  return phases.flatMap((p, i) => {
    const prev = phases[i - 1];
    if (!prev || prev.level === p.level) return [];
    return [prev.count !== p.count ? `${i + 1} 日起人力 ${prev.count} → ${p.count} 人` : `${i + 1} 日起每日人力需求改變`];
  }).join("、");
}

/** 某日參與人力計算的人：在職、非支援、不在新人獨立排班期間 */
export function staffIds(m: MonthDoc, day: number): string[] {
  return m.roster.filter(r => r.flags.active && !r.flags.support && !isNewOn(r, day)).map(r => r.personId);
}

/**
 * 可休人數 ＝ 在職（不含支援）− 當日需上班（D+N+S1）− 當日離開單位（8-4 類）＋ 單日微調。
 * 春節 D／N 由全外科輪值；可休只扣班表中本組實際上 D／N 或離開單位的人。
 */
export function offSlots(
  m: MonthDoc, day: number, h: HolidayDoc, shifts: ShiftDef[], cell: CellFn,
): number {
  const ids = staffIds(m, day);
  const cny = inCny(h, dateStr(m.ym, day));
  const reduce = new Set(shifts.filter(s => s.reducesOff ||
    (cny && s.staffing && (s.category === "D" || s.category === "N"))).map(s => s.code));
  const away = ids.filter(id => reduce.has(cell(id, day))).length;
  const need = cny ? null : needOf(m, day, h);
  const working = need ? need.D + need.N + need.S1 : 0;
  const adj = m.staffing.dayAdjust[day] ?? 0;
  return Math.max(0, ids.length - working - away + adj);
}

export function allOffSlots(m: MonthDoc, h: HolidayDoc, shifts: ShiftDef[], cell: CellFn): number[] {
  return Array.from({ length: daysIn(m.ym) }, (_, i) => offSlots(m, i + 1, h, shifts, cell));
}
