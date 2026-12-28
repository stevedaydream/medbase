import { describe, it, expect } from "vitest";
import { existsSync, readFileSync } from "fs";
import * as XLSX from "xlsx";
import { distribute, transferNight, computeQuotas, handoverV, holidayCount } from "./quota";
import { parseMonthSheet, parse84 } from "@/utils/sched/excelImport";
import { buildImport } from "@/utils/sched/importApply";
import { DEFAULT_SHIFTS, DEFAULT_QUOTA_ITEMS, emptyFlags, emptyMonth, type MonthDoc } from "../types";
import { emptyHolidays } from "../calendar";
import { needOf, setDayNeed } from "./staffing";

describe("distribute", () => {
  const el = ["a", "b", "c", "d"];
  it("餘數從 V 開始，X 為最後一位", () => {
    expect(distribute(el, 10, "c")).toEqual({ values: { a: 2, b: 2, c: 3, d: 3 }, x: "d" });
    expect(distribute(el, 11, "c")).toEqual({ values: { a: 3, b: 2, c: 3, d: 3 }, x: "a" });
  });
  it("整除時 X＝V 的前一位", () => {
    expect(distribute(el, 8, "c")).toEqual({ values: { a: 2, b: 2, c: 2, d: 2 }, x: "b" });
    expect(distribute(el, 8, "a").x).toBe("d");
  });
  it("V 不在名單時從第一位開始", () => {
    expect(distribute(el, 5, "z")).toEqual({ values: { a: 2, b: 1, c: 1, d: 1 }, x: "a" });
  });
});

describe("transferNight", () => {
  it("轉出者的 N 從 X 下一位起發給他人，收受者還 D", () => {
    const n = { a: 2, b: 2, c: 2, d: 1 }, d = { a: 2, b: 2, c: 2, d: 3 };
    const x = transferNight(["a", "b", "c", "d"], new Set(["b"]), n, d, "c");
    expect(n).toEqual({ a: 3, b: 0, c: 2, d: 2 });
    expect(d).toEqual({ a: 1, b: 4, c: 2, d: 2 });
    expect(x).toBe("a");
  });
});

describe("handoverV", () => {
  const item = DEFAULT_QUOTA_ITEMS[0]; // D
  const R = (id: string, f: Partial<ReturnType<typeof emptyFlags>> = {}) => ({ personId: id, flags: { ...emptyFlags(), ...f } });
  it("X 的下一位合格者，跳過不排 D", () => {
    const roster = [R("a"), R("b", { noD: true }), R("c")];
    expect(handoverV(item, roster, { v: "c", x: "a" }, roster)).toBe("c");
    expect(handoverV(item, roster, { v: "a", x: "c" }, roster)).toBe("a");
  });
  it("X 離開名單時從上月順序往後找", () => {
    const prev = [R("a"), R("b"), R("c"), R("d")];
    const next = [R("a"), R("c"), R("d")];
    expect(handoverV(item, prev, { v: "a", x: "b" }, next)).toBe("c");
  });
  it("沒有 X 時沿用 V", () => {
    expect(handoverV(item, [R("a")], { v: "a", x: null }, [R("a")])).toBe("a");
  });
});

describe("holidayCount", () => {
  it("2026-10：週六 5＋週日 4＋平日國定 2＝11", () => {
    const h = emptyHolidays();
    for (const d of ["2026-10-09", "2026-10-10", "2026-10-25", "2026-10-26"]) h.days[d] = "國";
    expect(holidayCount("202610", h)).toBe(11);
  });
});

it("D／N、OFF 和 W6 配額扣除春節輪值日，提前關病房算春節、一般日例外", () => {
  const holidays = emptyHolidays();
  holidays.cny = [{ from: "2027-02-04", to: "2027-02-10" }];
  holidays.cnyCloseDays = 1;
  holidays.cnyNormal = ["2027-02-05"];
  const month = emptyMonth("202702");
  month.roster = ["a", "b", "c"].map(personId => ({ personId, flags: emptyFlags() }));
  const input = { month, holidays, shifts: DEFAULT_SHIFTS, items: DEFAULT_QUOTA_ITEMS, cell: () => "" };
  const result = computeQuotas(input);
  expect(result.totals).toMatchObject({ D: 22, N: 22 });
  expect(Object.values(result.quotas).reduce((sum, q) => sum + q.D + q.N, 0)).toBe(44);
  const legacy = computeQuotas({ ...input, month: { ...month, status: "published", frozenQuotas: {} } });
  expect(legacy.totals).toMatchObject({ D: 28, N: 28 });
  const cnyDays = [3, 4, 6, 7, 8, 9];
  expect(result.totals.OFF).toBe(legacy.totals.OFF - cnyDays.reduce((sum, day) => sum + result.offSlots[day - 1], 0));
  expect(result.fixedOff).toBe(legacy.fixedOff - 2); // 春節輪值期間的週六、週日
  expect(result.offSlots).toEqual(legacy.offSlots);
  expect(result.offSlots[5]).toBeGreaterThan(0);
  expect(result.totals.W6OFF).toBe(legacy.totals.W6OFF - result.offSlots[5]);
  expect(Object.values(result.quotas).reduce((sum, q) => sum + q.W6OFF, 0)).toBe(result.totals.W6OFF);
  const publishedWithDnRule = computeQuotas({
    ...input, month: { ...month, status: "published", frozenQuotas: {}, frozenQuotaExcludesCny: true },
  });
  expect(publishedWithDnRule.totals).toMatchObject({ D: 22, N: 22, OFF: legacy.totals.OFF, W6OFF: legacy.totals.W6OFF });
});

describe("新人獨立排班的配額", () => {
  const R = (id: string, f: Partial<ReturnType<typeof emptyFlags>> = {}, newUntil?: number) => ({ personId: id, flags: { ...emptyFlags(), ...f }, newUntil });
  const run = (roster: MonthDoc["roster"]) => computeQuotas({
    month: { ...emptyMonth("202611"), roster }, holidays: emptyHolidays(), shifts: DEFAULT_SHIFTS,
    items: DEFAULT_QUOTA_ITEMS.filter(i => i.id === "D"), cell: () => "",
  });
  it("整月新人沒有配額目標，D 全分給正式人員", () => {
    const r = run([R("a"), R("b"), R("n", { noStaff: true })]);
    expect(r.quotas.n).toBeUndefined();
    expect(r.quotas.a.D + r.quotas.b.D).toBe(r.totals.D);
  });
  it("月中併入（15 日起）：依併入天數折算約半份，總數不變", () => {
    const r = run([R("a"), R("b"), R("n", { noStaff: true }, 15)]);
    const full = r.quotas.a.D;
    expect(r.quotas.n.D).toBeLessThan(full);
    expect(r.quotas.n.D).toBeGreaterThan(0);
    expect(r.quotas.a.D + r.quotas.b.D + r.quotas.n.D).toBe(r.totals.D);
  });
  it("月中併入又勾 OFF 固定＝假日數：拿併入後的假日數，其餘分給別人", () => {
    // 2026/11：16 日起的假日為 21、22、28、29
    const r = computeQuotas({
      month: { ...emptyMonth("202611"), roster: ["a", "b", "c", "d"].map(id => R(id)).concat(R("n", { noStaff: true, fixedHolidayOff: true }, 15)) },
      holidays: emptyHolidays(), shifts: DEFAULT_SHIFTS, items: DEFAULT_QUOTA_ITEMS.filter(i => i.id === "OFF"), cell: () => "",
    });
    expect(r.totals.OFF).toBeGreaterThan(4);
    expect(r.quotas.n.OFF).toBe(4);
    expect(Object.values(r.quotas).reduce((sum, q) => sum + q.OFF, 0)).toBe(r.totals.OFF);
  });
});

describe("單日人力", () => {
  const setup = () => {
    const h = emptyHolidays();
    const m: MonthDoc = { ...emptyMonth("202611"), roster: ["a", "b", "c", "d", "e", "f", "g", "h"].map(id => ({ personId: id, flags: emptyFlags() })) };
    const run = () => computeQuotas({ month: m, holidays: h, shifts: DEFAULT_SHIFTS, items: DEFAULT_QUOTA_ITEMS.filter(i => ["D", "N", "OFF"].includes(i.id)), cell: () => "" });
    const sum = (r: ReturnType<typeof run>, k: string) => Object.values(r.quotas).reduce((a, q) => a + q[k], 0);
    return { h, m, run, sum };
  };
  it("只改那一天：配額總數、每人配額與當日可休跟著變，其他天不變", () => {
    const { h, m, run, sum } = setup();
    const before = run();
    setDayNeed(m, 10, { D: 2, N: 1, S1: 4 }, h); // 平日 D 1 → 2
    const after = run();
    expect(after.totals).toMatchObject({ D: before.totals.D + 1, N: before.totals.N, OFF: before.totals.OFF - 1 });
    expect([sum(after, "D"), sum(after, "OFF")]).toEqual([after.totals.D, after.totals.OFF]);
    expect(after.offSlots.map((v, i) => v - before.offSlots[i]).flatMap((v, i) => v ? [[i + 1, v]] : [])).toEqual([[10, -1]]);
  });
  it("優先於日期區段；清除或改回相同數字時恢復依人力表", () => {
    const { h, m, run } = setup();
    const before = run();
    m.staffing.ranges.push({ from: 1, to: 15, table: { ...m.staffing.base, weekday: { D: 1, N: 1, S1: 3 } } });
    setDayNeed(m, 10, { D: 1, N: 1, S1: 5 }, h);
    expect([needOf(m, 9, h).S1, needOf(m, 10, h).S1]).toEqual([3, 5]);
    setDayNeed(m, 10, { D: 1, N: 1, S1: 3 }, h);
    expect(m.staffing.dayNeed).toBeUndefined();
    m.staffing.ranges = [];
    setDayNeed(m, 10, { D: 2, N: 2, S1: 2 }, h);
    setDayNeed(m, 10, null, h);
    expect(run()).toEqual(before);
  });
  it("春節輪值日不能設定", () => {
    const { h, m } = setup();
    h.cny = [{ from: "2026-11-10", to: "2026-11-12" }];
    setDayNeed(m, 10, { D: 3, N: 3, S1: 3 }, h);
    expect(m.staffing.dayNeed).toBeUndefined();
  });
});

// ── 與醫院 Excel 202610 逐項比對 ─────────────────────────────────────
const XLS = "data/9A值班表(排班用、預班)-9A9B combind.xls";
const hasXls = existsSync(XLS);

describe.skipIf(!hasXls)("Excel 202610 配額一致性", () => {
  const wb = hasXls ? XLSX.read(readFileSync(XLS)) : null!;
  const codes = DEFAULT_SHIFTS.map(s => s.code);
  const out = hasXls ? buildImport({
    base: parseMonthSheet(wb, "202610", codes), extras: [], p84: parse84(wb), people: [],
    holidays: emptyHolidays(), holidayDuty: {}, legacyUsers: [], physicians: [], now: "",
  }) : null!;
  const m = hasXls ? out.months[0] : ({} as MonthDoc);
  // 以匯入的 V 為起點重算（X 由引擎算出）
  const start: MonthDoc = hasXls ? { ...m, markers: Object.fromEntries(Object.entries(m.markers).map(([k, v]) => [k, { v: v.v, x: null }])) } : m;
  const name = (id: string | null) => out.people.find(p => p.id === id)?.name;

  it("Excel 算配額時 8-4 尚未填入：不含 8-4 重算，四項配額與 X 完全一致", () => {
    const r = computeQuotas({
      month: start, holidays: out.holidays, shifts: DEFAULT_SHIFTS, items: DEFAULT_QUOTA_ITEMS,
      cell: (id, d) => { const v = m.schedule[id][d - 1]; return v === "8-4" ? "" : v; },
    });
    expect(r.totals).toEqual({ D: 31, N: 31, OFF: 121, W6OFF: 19 });
    expect(r.fixedOff).toBe(11);
    expect(r.quotas).toEqual(m.frozenQuotas);
    for (const k of ["D", "N", "OFF", "W6OFF"]) expect(name(r.markers[k].x)).toBe(name(m.markers[k].x));
  });

  it("含 8-4（10/4、10/18）時 OFF 總數為 119", () => {
    const r = computeQuotas({
      month: start, holidays: out.holidays, shifts: DEFAULT_SHIFTS, items: DEFAULT_QUOTA_ITEMS,
      cell: (id, d) => m.schedule[id][d - 1],
    });
    expect(r.totals.OFF).toBe(119);
    expect(r.offSlots[3]).toBe(6);  // 10/4 週日：9 − 2 − 1
    expect(r.offSlots[4]).toBe(3);  // 10/5 平日：9 − 6
  });

  it("交接到 202611：X 的下一位", () => {
    const next = { ...emptyMonth("202611"), roster: m.roster };
    const v = Object.fromEntries(DEFAULT_QUOTA_ITEMS.map(it => [it.id, name(handoverV(it, m.roster, m.markers[it.id], next.roster))]));
    expect(v).toEqual({ D: "張心柔", N: "詹雅慈", OFF: "馮佳祺", W6OFF: "黃郁芳" });
  });
});
