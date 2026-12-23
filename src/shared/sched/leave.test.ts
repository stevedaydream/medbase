import { describe, it, expect } from "vitest";
import {
  annualDaysAt, grantPoints, requiredOffDays, leaveLedger, lowBalances, fmtLeave, leaveOf, compAccrueOf, hourlyOf, monthlyCounted,
  packDutyPay, unpackDutyPay, fmtDutyPay, hasDutyPay, DEFAULT_LEAVE_RULES as R, type LeaveInput, type LeaveMonthInput,
} from "./leave";
import { DEFAULT_SHIFTS } from "./types";
import { emptyHolidays, daysIn } from "./calendar";

/** 某月每天的班（day → code），其他天空白 */
const month = (ym: string, codes: Record<number, string>, published = true): LeaveMonthInput =>
  ({ ym, published, code: d => codes[d] ?? "" });

const base = (over: Partial<LeaveInput> = {}): LeaveInput => ({
  hireDate: "2025-03-01", rules: R, open: undefined, shifts: DEFAULT_SHIFTS, holidays: emptyHolidays(),
  months: [], overtime: [], pay: undefined, ...over,
});

/** 整月都排 OFF 的天數（讓「沒休完」為 0） */
const allOff = (ym: string, extra: Record<number, string> = {}) =>
  Object.fromEntries(Array.from({ length: daysIn(ym) }, (_, i) => [i + 1, extra[i + 1] ?? "OFF"]));

describe("特休額度", () => {
  it("年資表（勞基法 §38）", () => {
    expect([5, 6, 12, 24, 36, 60, 119, 120, 132, 400].map(m => annualDaysAt(R, m))).toEqual([0, 3, 7, 10, 14, 15, 15, 16, 17, 30]);
  });
  it("滿半年與每個到職週年給額度", () => {
    expect(grantPoints("2020-03-15", "2021-12-31")).toEqual([{ date: "2020-09-15", months: 6 }, { date: "2021-03-15", months: 12 }]);
    expect(grantPoints("2020-08-31", "2021-03-01")[0].date).toBe("2021-02-28");
    expect(grantPoints("", "2030-01-01")).toEqual([]);
  });
});

describe("應休天數", () => {
  it("週六＋週日＋國定假日，同一天只算一次", () => {
    const h = { ...emptyHolidays(), days: { "2026-10-09": "補假", "2026-10-10": "國慶日", "2026-10-25": "光復" } };
    expect(requiredOffDays("202610", h)).toBe(10);
  });
});

describe("假勤帳", () => {
  it("到職週年給新額度；當期剩餘轉展延，休假先扣展延", () => {
    const l = leaveLedger(base({
      open: { from: "202602", annual: 16, carry: 0, carryUntil: "", comp: 0, swap: 0 },
      months: [month("202602", allOff("202602")), month("202603", allOff("202603", { 10: "特休" }))],
    }));
    expect(l.balance.annualQuota).toBe(56);
    expect(l.balance.carry).toBe(8);
    expect(l.balance.carryUntil).toBe("2027-03-01");
    expect(l.balance.annual).toBe(56);
    expect(l.balance.nextGrant).toBe("2027-03-01");
    expect(l.months["202603"].used.annual).toBe(8);
  });
  it("展延到期作廢並記錄", () => {
    const l = leaveLedger(base({
      hireDate: "",
      open: { from: "202602", annual: 0, carry: 8, carryUntil: "2026-02-15", comp: 0, swap: 0 },
      months: [month("202602", allOff("202602"))],
    }));
    expect(l.balance.carry).toBe(0);
    expect(l.balance.expired).toEqual([{ date: "2026-02-15", hours: 8 }]);
  });
  it("今天以後才到期的展延不作廢；週年日只找到需要的範圍", () => {
    const l = leaveLedger(base({
      hireDate: "2024-11-20", today: "2026-10-05",
      open: { from: "202610", annual: 40, carry: 16, carryUntil: "2026-10-31", comp: 0, swap: 0 },
      months: [month("202610", allOff("202610"))],
    }));
    expect(l.balance.carry).toBe(16);
    expect(l.balance.expired).toEqual([]);
    expect(l.balance.annualQuota).toBe(56);
    expect(l.balance.nextGrant).toBe("2026-11-20");
  });
  it("期初的展延到期日晚於週年時兩筆並存，先扣先到期的", () => {
    const l = leaveLedger(base({
      open: { from: "202602", annual: 8, carry: 16, carryUntil: "2026-06-01", comp: 0, swap: 0 },
      months: [month("202603", allOff("202603", { 10: "特休" }))],
    }));
    expect(l.balance.carry).toBe(16);
    expect(l.balance.carryUntil).toBe("2026-06-01");
  });
  it("補假：值班超時＋沒休完（只在發布後計入）", () => {
    const codes: Record<number, string> = { 2: "D", 3: "N" };
    for (const d of [1, 7, 8, 14, 15, 21, 22]) codes[d] = "OFF";    // 2026-02 週末 8 天，只休 7 天
    const l = leaveLedger(base({ hireDate: "", months: [month("202602", codes)] }));
    expect(l.months["202602"].compFromShifts).toBe(8);
    expect(l.months["202602"].requiredOff).toBe(8);
    expect(l.months["202602"].compFromUnrest).toBe(8);
    expect(l.balance.comp).toBe(16);
    const draft = leaveLedger(base({ hireDate: "", months: [month("202602", codes, false)] }));
    expect(draft.balance.comp).toBe(0);
  });
  it("自訂的「國」（休息日、不扣假）算已休，不多給補假；特休、非休息日的班不算", () => {
    const codes: Record<number, string> = {};
    for (const d of [1, 7, 8, 14, 15, 21, 22]) codes[d] = "OFF"; // 2026-02 應休 8 天
    const nat = { code: "國", name: "國定假日", color: "rose", hotkey: "", hours: 0, staffing: false, takesOff: true, reducesOff: false, isRest: true, category: "OTHER" as const };
    const run = (code: string, isRest = true) => leaveLedger(base({
      hireDate: "", shifts: [...DEFAULT_SHIFTS, { ...nat, isRest }], months: [month("202602", { ...codes, 28: code })],
    })).months["202602"];
    expect(run("國")).toMatchObject({ offDays: 8, compFromUnrest: 0 });
    expect(run("特休").compFromUnrest).toBe(8);
    expect(run("國", false).compFromUnrest).toBe(8);
  });
  it("補換假：加班登記；使用補假、補換假扣餘額", () => {
    const l = leaveLedger(base({
      hireDate: "",
      open: { from: "202602", annual: 0, carry: 0, carryUntil: "", comp: 10, swap: 0 },
      months: [month("202602", allOff("202602", { 3: "補假", 4: "補換假" }))],
      overtime: [{ ym: "202602", day: 5, hours: 3 }, { ym: "202601", day: 5, hours: 9 }],
    }));
    expect(l.balance.comp).toBe(2);
    expect(l.balance.swap).toBe(-5);
    expect(l.months["202602"].swapFromOvertime).toBe(3);
  });
  it("值班費：個人設定優先、否則班別預設；國定假日乘倍率", () => {
    const shifts = DEFAULT_SHIFTS.map(s => s.code === "D" ? { ...s, dutyPay: 1000 } : s.code === "N" ? { ...s, dutyPay: 1500 } : s);
    const l = leaveLedger(base({
      hireDate: "", shifts,
      rules: { ...R, holidayPayRate: 2 },
      holidays: { ...emptyHolidays(), days: { "2026-02-03": "測試假日" } },
      months: [month("202602", allOff("202602", { 2: "D", 3: "D", 4: "N" }))],
      pay: { hourly: 300, dutyPay: { N: 2000 } },
    }));
    expect(l.months["202602"].dutyPay).toBe(1000 + 2000 + 2000);
    expect(l.months["202602"].dutyPayDefaults).toEqual(["D"]);
  });
  it("值班費依日別分價：沒填的日別用平日價；有自己價的國定假日不乘倍率；補班日算平日", () => {
    // 2026-02：2 日週一、7 日週六、8 日週日、9 日國定（無國定價→平日價×倍率）、10 日春節、14 日週六補班
    const shifts = DEFAULT_SHIFTS.map(s => s.code === "N" ? { ...s, dutyPay: { weekday: 1000, saturday: 1500, sunday: 2000, cny: 5000 } } : s);
    const l = leaveLedger(base({
      hireDate: "", shifts,
      rules: { ...R, holidayPayRate: 2 },
      holidays: { ...emptyHolidays(), days: { "2026-02-09": "測試假日" }, workdays: ["2026-02-14"], cny: [{ from: "2026-02-10", to: "2026-02-10" }] },
      months: [month("202602", allOff("202602", { 2: "N", 7: "N", 8: "N", 9: "N", 10: "N", 14: "N" }))],
    }));
    const st = l.months["202602"];
    expect(st.dutyPay).toBe(1000 + 1500 + 2000 + 2000 + 5000 + 1000);
    expect(st.dutyPayByDay).toEqual({
      weekday: { count: 2, amount: 2000 }, saturday: { count: 1, amount: 1500 }, sunday: { count: 1, amount: 2000 },
      holiday: { count: 1, amount: 2000 }, cny: { count: 1, amount: 5000 },
    });
    // 個人設定整組覆蓋預設（只填平日＝各日同價）
    const own = leaveLedger(base({
      hireDate: "", shifts, months: [month("202602", allOff("202602", { 7: "N", 8: "N" }))],
      pay: { hourly: 0, dutyPay: { N: 1200 } },
    }));
    expect(own.months["202602"].dutyPay).toBe(2400);
    expect(own.months["202602"].dutyPayDefaults).toEqual([]);
  });
  it("值班費格式轉換", () => {
    expect(packDutyPay({ weekday: 1000, saturday: "" })).toBe(1000);
    expect(packDutyPay({ weekday: "", sunday: 2000 })).toEqual({ sunday: 2000 });
    expect(packDutyPay({})).toBeUndefined();
    expect(unpackDutyPay(1500)).toEqual({ weekday: 1500 });
    expect(fmtDutyPay({ weekday: 1000, cny: 3000 })).toBe("平日 1000／春節 3000");
    expect(hasDutyPay({})).toBe(false);
  });
});

describe("提醒與顯示", () => {
  it("該月有排、扣完低於門檻才提醒；特休與展延合併", () => {
    const l = leaveLedger(base({
      hireDate: "",
      open: { from: "202602", annual: 16, carry: 8, carryUntil: "2027-01-01", comp: 80, swap: 0 },
      months: [month("202602", allOff("202602", { 3: "特休", 4: "補假" }))],
    }));
    expect(lowBalances(l, "202602", R)).toEqual([{ kind: "annual", hours: 16 }]);
    expect(lowBalances(l, "202603", R)).toEqual([]);
  });
  it("班別預設：依代號扣假、12 小時上班班別累積 4 小時補假", () => {
    expect(leaveOf({ ...DEFAULT_SHIFTS[0], code: "特休", leave: undefined })).toEqual({ kind: "annual", hours: 8 });
    expect(leaveOf(DEFAULT_SHIFTS.find(s => s.code === "公假"))).toBeNull();
    expect(compAccrueOf(DEFAULT_SHIFTS.find(s => s.code === "D"))).toBe(4);
    expect(compAccrueOf(DEFAULT_SHIFTS.find(s => s.code === "S1"))).toBe(0);
    expect(compAccrueOf({ ...DEFAULT_SHIFTS[0], compAccrue: 2 })).toBe(2);
  });
  it("時薪：有薪資結構用月薪 ÷ 240（只算計入的項目），否則用手動填的", () => {
    const salary = { base: 48000, professional: 12000, custom: [{ name: "職務加給", amount: 3000, counted: true }, { name: "交通津貼", amount: 2000, counted: false }] };
    expect(monthlyCounted(salary)).toBe(63000);
    expect(hourlyOf({ hourly: 999, dutyPay: {}, salary }, R)).toBe(262.5);
    expect(hourlyOf({ hourly: 300, dutyPay: {} }, R)).toBe(300);
    expect(hourlyOf({ hourly: 300, dutyPay: {}, salary: { base: 0, professional: 0, custom: [] } }, R)).toBe(300);
    expect(hourlyOf({ hourly: 0, dutyPay: {}, salary: { base: 50000, professional: 0, custom: [] } }, { ...R, hourlyDivisor: 300 })).toBe(166.67);
    expect(hourlyOf(null, R)).toBe(0);
  });
  it("時數換算", () => {
    expect(fmtLeave(20)).toBe("2 天 4 小時");
    expect(fmtLeave(16)).toBe("2 天");
    expect(fmtLeave(-4)).toBe("−4 小時");
  });
});
