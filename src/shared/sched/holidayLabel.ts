import type { HolidayDoc } from "./types";
import { addDays, inCny, isCnyNormal } from "./calendar";

/** 國定假日簡寫（月曆格子放不下全名）；不在表內的取前 2 個字 */
export const HOLIDAY_SHORT: Record<string, string> = {
  開國紀念日: "元旦",
  農曆除夕: "除夕",
  小年夜: "小年夜",
  春節: "春節",
  和平紀念日: "228",
  兒童節: "兒童",
  清明節: "清明",
  勞動節: "勞動",
  端午節: "端午",
  中秋節: "中秋",
  "孔子誕辰紀念日/教師節": "教師",
  國慶日: "國慶",
  臺灣光復暨金門古寧頭大捷紀念日: "光復",
  行憲紀念日: "行憲",
  補假: "補假",
  國定假日: "國定",
};

export function holidayShort(name: string): string {
  const n = name.trim();
  return HOLIDAY_SHORT[n] ?? n.slice(0, 2);
}

/** 月曆上某天的標記：國定假日與春節輪值區間（紅）、補班日（一般顏色） */
export interface DayMark { label: string; red: boolean }

export function dayMark(h: HolidayDoc, date: string): DayMark | null {
  const name = h.days[date];
  // 春節指定為一般日：照常上班，顯示名稱但不標紅
  if (name && isCnyNormal(h, date)) return { label: holidayShort(name), red: false };
  if (name) return { label: holidayShort(name), red: true };
  if (inCny(h, date)) return { label: "春節", red: true };
  if (h.workdays.includes(date)) return { label: "補班", red: false };
  return null;
}

const CN_NUM = ["", "一", "二", "三", "四", "五", "六", "七", "八", "九", "十"];

/**
 * 春節期間某天的農曆稱呼：以假日表的「除夕」為準往後推初一、初二…，前一天是小年夜。
 * 找不到除夕（假日表沒匯入）或更早的日子就回到一般假日簡寫。
 */
export function cnyDayLabel(h: HolidayDoc, date: string): string {
  for (let n = -1; n <= 20; n++) {
    const eve = addDays(date, -n); // date＝除夕＋n
    if (!(h.days[eve] ?? "").includes("除夕")) continue;
    if (n === -1) return "小年夜";
    if (n === 0) return "除夕";
    if (n <= 10) return `初${CN_NUM[n]}`;
    return `${n === 20 ? "二十" : `十${CN_NUM[n - 10]}`}`;
  }
  const name = h.days[date];
  return name ? holidayShort(name) : "";
}
