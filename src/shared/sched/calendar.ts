import type { DayType, HolidayDoc } from "./types";

const pad = (n: number) => String(n).padStart(2, "0");

export function ymParts(ym: string): { y: number; m: number } {
  return { y: Number(ym.slice(0, 4)), m: Number(ym.slice(4, 6)) };
}

export function toYm(y: number, m: number): string {
  const d = new Date(y, m - 1, 1);
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}`;
}

export const nextYm = (ym: string) => { const { y, m } = ymParts(ym); return toYm(y, m + 1); };
export const prevYm = (ym: string) => { const { y, m } = ymParts(ym); return toYm(y, m - 1); };

export function daysIn(ym: string): number {
  const { y, m } = ymParts(ym);
  return new Date(y, m, 0).getDate();
}

export function dateStr(ym: string, day: number): string {
  const { y, m } = ymParts(ym);
  return `${y}-${pad(m)}-${pad(day)}`;
}

/** 0=日 … 6=六 */
export function dowOf(ym: string, day: number): number {
  const { y, m } = ymParts(ym);
  return new Date(y, m - 1, day).getDay();
}

/** 春節區間內指定為「一般日」（醫院照常上班）：不算春節輪值、也不算國定假日 */
export function isCnyNormal(h: HolidayDoc, date: string): boolean {
  return !!h.cnyNormal?.includes(date);
}

export function isHoliday(h: HolidayDoc, date: string): boolean {
  return date in h.days && !isCnyNormal(h, date);
}

/** 日期落在某個春節輪值區間內（不論是否指定為一般日） */
export function inCnyRange(h: HolidayDoc, date: string): boolean {
  return cnyDutyRanges(h).some(r => date >= r.from && date <= r.to);
}

/** 日期落在春節放假區間內（不含關病房提前輪值的日子、不含指定為一般日） */
export function inCnyHoliday(h: HolidayDoc, date: string): boolean {
  return h.cny.some(r => date >= r.from && date <= r.to) && !isCnyNormal(h, date);
}

/**
 * 春節實際輪值區間：從關病房那天起算。cny 存的是放假區間，有設定 cnyCloseDays 時整段提前那幾天
 * （例：2027 放假 2/4～2/10、放假前 1 天關病房 → 輪值 2/3～2/9）。year 是該次春節所屬年份。
 */
export function cnyDutyRanges(h: HolidayDoc): { from: string; to: string; year: string }[] {
  const n = Math.max(0, Math.trunc(h.cnyCloseDays ?? 0));
  return [...h.cny].sort((a, b) => a.from.localeCompare(b.from))
    .map(r => ({ from: addDays(r.from, -n), to: addDays(r.to, -n), year: r.from.slice(0, 4) }));
}

/** 國定假日優先；補班日視為平日 */
export function dayTypeOf(ym: string, day: number, h: HolidayDoc): DayType {
  const ds = dateStr(ym, day);
  if (isHoliday(h, ds)) return "holiday";
  if (h.workdays.includes(ds)) return "weekday";
  const dw = dowOf(ym, day);
  if (dw === 6) return "saturday";
  if (dw === 0) return "sunday";
  return "weekday";
}

/** 休息日（週六、週日、國定假日；補班日除外） */
export function isRestDay(ym: string, day: number, h: HolidayDoc): boolean {
  return dayTypeOf(ym, day, h) !== "weekday";
}

/** 春節輪值日（區間內、且沒有指定為一般日） */
export function inCny(h: HolidayDoc, date: string): boolean {
  return inCnyRange(h, date) && !isCnyNormal(h, date);
}

/** 月份間的日期逐日推進（跨月用） */
export function addDays(date: string, n: number): string {
  const [y, m, d] = date.split("-").map(Number);
  const t = new Date(y, m - 1, d + n);
  return `${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(t.getDate())}`;
}

export function ymOfDate(date: string): string {
  return date.slice(0, 4) + date.slice(5, 7);
}

export function dayOfDate(date: string): number {
  return Number(date.slice(8, 10));
}

export function dowOfDate(date: string): number {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(y, m - 1, d).getDay();
}

export const WEEKDAY_LABEL = ["日", "一", "二", "三", "四", "五", "六"];

export function isRegularWeekendDay(h: HolidayDoc, date: string): boolean {
  const dow = dowOfDate(date);
  return (dow === 6 || dow === 0) && !h.workdays.includes(date) && !isHoliday(h, date) && !inCny(h, date);
}

export function emptyHolidays(): HolidayDoc {
  return { days: {}, workdays: [], cny: [] };
}
