import { describe, it, expect } from "vitest";
import { planEmpSwap, docsOfPatch } from "./empSwap";
import { applyToState, opCreateSwap, opDeleteSwap, cnyByNotice, type OpsState } from "./ops";
import { addCnySwap, removeCnySwap, cnyDiff, cnySwapActive } from "./cnyOrder";
import { recomputeCny } from "./engine/rotation";
import { staffPhases, staffPhaseText } from "./engine/staffing";
import { syncCnyCells } from "./cnySync";
import { DEFAULT_SHIFTS, DEFAULT_QUOTA_ITEMS, DEFAULT_RULES, emptyFlags, emptyMonth, type CnyDoc, type Person } from "./types";
import { emptyHolidays, dayTypeOf } from "./calendar";

const P = (id: string, order: number): Person => ({
  id, name: id.toUpperCase(), unit: "9A", ext: "", his: id, role: id === "e" ? "super" : "employee", code84: "", order,
  exempt84: false, exemptCny: false, active: true,
});
const NOW = "2026-12-23T00:00:00.000Z", TODAY = "20261223";

/** 2027/2 已發布，春節 2/4～2/7；輪值 a b x c 依序 D（x 在別的群組，不在名單） */
function base(roster = ["a", "b", "c", "d", "e"]): OpsState {
  const people = ["a", "b", "x", "c", "d", "e"].map(P);
  const holidays = emptyHolidays();
  holidays.cny.push({ from: "2027-02-04", to: "2027-02-07" });
  for (const d of ["04", "05", "06", "07"]) holidays.days[`2027-02-${d}`] = "春節";
  const cny = recomputeCny({ lastD: { "2026": "e" }, log: [], order: people.map(p => p.id) }, people, holidays);
  const m = { ...emptyMonth("202702"), status: "published" as const, publishedAt: "2026-12-20T00:00:00Z", frozenQuotas: {} };
  m.frozenQuotaExcludesCny = m.frozenOffExcludesCny = m.frozenW6ExcludesCny = true;
  m.roster = roster.map(id => ({ personId: id, flags: emptyFlags() }));
  for (const id of roster) m.schedule[id] = Array.from({ length: 28 }, (_, i) => dayTypeOf("202702", i + 1, holidays) === "weekday" ? "S1" : "OFF");
  for (const e of cny.log) for (const c of ["D", "N"] as const) {
    const id = e[c]!;
    if (m.schedule[id]) m.schedule[id][Number(e.date.slice(8)) - 1] = c;
  }
  return {
    people, shifts: DEFAULT_SHIFTS, quotaItems: DEFAULT_QUOTA_ITEMS, rules: DEFAULT_RULES, debts: [], holidays, holidayDuty: {},
    duty84: { log: [], removedDates: [], addedDates: [] }, cny, months: { "202702": m }, prebooks: {},
  };
}
const N5 = "2027-02-05"; // 2/5：D＝b、N＝a
const on = (s: OpsState, id: string, d: number) => s.months["202702"].schedule[id][d - 1];
const holder = (c: CnyDoc, date: string, code: "D" | "N") => c.log.find(e => e.date === date)![code];
const give = (s: OpsState, from: string, to: string, by = NOW) => {
  const cny = addCnySwap(s.cny, [{ date: N5, code: "N", from, to }], "S", by);
  return { s: { ...s, cny }, cells: cnyDiff(s.cny.log, cny.log) };
};

describe("班表換班 → 春節輪值", () => {
  it("員工換班生效時輪值表一起換，並寫回 cny 文件", () => {
    const s = base();
    expect([holder(s.cny, N5, "D"), holder(s.cny, N5, "N"), on(s, "a", 5)]).toEqual(["b", "a", "N"]);
    const p = planEmpSwap(s, { ym: "202702", kind: "same", a: "a", b: "d", give: [5], take: [], note: "" }, "r", "A", NOW, TODAY);
    expect(p.hard).toEqual([]);
    expect(holder(p.patch.cny!, N5, "N")).toBe("d");
    expect(Object.keys(docsOfPatch({}, p.patch, NOW))).toContain("cny");
    // 重算後仍保留
    expect(holder(recomputeCny(p.patch.cny!, s.people, s.holidays), N5, "N")).toBe("d");
  });

  it("不是春節的班不動輪值表；輪值表已先換好的不重複", () => {
    const s = base();
    s.months["202702"].schedule.a[15] = "D";
    expect(opCreateSwap(s, "202702", 16, "a", "d", "", "S", NOW).cny).toBeUndefined();
    const g = give(s, "a", "d");
    const p = opCreateSwap(g.s, "202702", 5, "a", "d", "", "S", NOW);
    expect(p.cny).toBeUndefined();
    expect(p.months[0].schedule.d[4]).toBe("N");
  });

  it("同一天 D、N 對調：兩格都換", () => {
    const s = base();
    const p = opCreateSwap(s, "202702", 5, "a", "b", "", "S", NOW);
    expect([holder(p.cny!, N5, "D"), holder(p.cny!, N5, "N")]).toEqual(["a", "b"]);
  });

  it("刪除換班：輪值表一起還原", () => {
    const s = base();
    const s1 = applyToState(s, opCreateSwap(s, "202702", 5, "a", "d", "", "S", NOW));
    const s2 = applyToState(s1, opDeleteSwap(s1, "202702", s1.months["202702"].swaps![0].id, "S"));
    expect(s2.cny.log).toEqual(s.cny.log);
    expect(s2.cny.swaps).toEqual([]);
    expect(on(s2, "a", 5)).toBe("N");
  });

  it("非 super：不寫輪值表，改通知 super", () => {
    const s = base();
    const p = cnyByNotice(s, opCreateSwap(s, "202702", 5, "a", "d", "", "S", NOW), NOW);
    expect(p.cny).toBeUndefined();
    expect(p.notices.filter(n => n.personId === "e").map(n => n.text).join()).toContain("02/05 N A → D");
  });
});

describe("春節輪值 → 已發布班表", () => {
  it("同群組：整格對調、記換班、不重複通知；取消時還原", () => {
    const s = base();
    const g = give(s, "a", "d");
    const p = syncCnyCells(g.s, g.cells, false, "S", NOW);
    expect(p.notices).toEqual([]);
    const s1 = applyToState(g.s, p);
    expect([on(s1, "a", 5), on(s1, "d", 5), s1.months["202702"].swaps!.length, s1.debts.length]).toEqual(["OFF", "N", 1, 0]);
    const cny = removeCnySwap(s1.cny, s1.cny.swaps![0].group);
    const s2 = applyToState({ ...s1, cny }, syncCnyCells({ ...s1, cny }, cnyDiff(s1.cny.log, cny.log), true, "S", NOW));
    expect(s2.months["202702"].schedule).toEqual(s.months["202702"].schedule);
    expect(s2.months["202702"].swaps).toEqual([]);
    expect(s2.cny.log).toEqual(s.cny.log);
  });

  it("班表已先換好：不重複套用", () => {
    const s = base();
    const m = s.months["202702"];
    [m.schedule.a[4], m.schedule.d[4]] = ["OFF", "N"];
    const g = give(s, "a", "d");
    const p = syncCnyCells(g.s, g.cells, false, "S", NOW);
    expect([p.months, p.warnings]).toEqual([[], []]);
  });

  it("從輪值表取消員工跨日換班：整張申請還原，並提示其他日子", () => {
    const s = base();
    s.months["202702"].schedule.d[16] = "D";
    const s1 = applyToState(s, planEmpSwap(s, { ym: "202702", kind: "cross", a: "a", b: "d", give: [5], take: [17], note: "" }, "r", "A", NOW, TODAY).patch);
    const cny = removeCnySwap(s1.cny, s1.cny.swaps![0].group);
    const p = syncCnyCells({ ...s1, cny }, cnyDiff(s1.cny.log, cny.log), true, "S", NOW);
    expect(p.months[0].schedule).toEqual(s.months["202702"].schedule);
    expect(p.warnings.join()).toContain("2/17");
  });

  it("跨群組：交出的人變 OFF；接手的群組改成 N；取消時各自還原", () => {
    const s = base(), other = base(["x", "e"]);
    const g = give(s, "a", "x");
    const undoCells = cnyDiff(g.s.cny.log, s.cny.log);
    const s1 = applyToState(g.s, syncCnyCells(g.s, g.cells, false, "S", NOW));
    expect(on(s1, "a", 5)).toBe("OFF");
    const o0 = { ...other, cny: g.s.cny };
    const o1 = applyToState(o0, syncCnyCells(o0, g.cells, false, "S", NOW));
    expect([on(o1, "x", 5), o1.months["202702"].changeLog!.length]).toEqual(["N", 1]);
    expect(on(applyToState(s1, syncCnyCells({ ...s1, cny: s.cny }, undoCells, true, "S", NOW)), "a", 5)).toBe("N");
    expect(on(applyToState(o1, syncCnyCells({ ...o1, cny: s.cny }, undoCells, true, "S", NOW)), "x", 5)).toBe("OFF");
  });

  it("排班中不自動改，只提示；開放預班不處理", () => {
    const s = base();
    const g = give(s, "a", "d");
    g.s.months["202702"].status = "scheduling";
    const p = syncCnyCells(g.s, g.cells, false, "S", NOW);
    expect(p.months).toEqual([]);
    expect(p.warnings.join()).toContain("正在排班");
    g.s.months["202702"].status = "open";
    expect(syncCnyCells(g.s, g.cells, false, "S", NOW).warnings).toEqual([]);
  });

  it("連續換手：最初的人保留，取消最後一筆回到中間的人；換回原本的人不算換班", () => {
    const s = base();
    const s1 = give(s, "a", "d", "2026-12-23T01").s;
    const s2 = give(s1, "d", "c", "2026-12-23T02").s;
    expect(s2.cny.log.find(e => e.date === N5)!.orig).toEqual({ N: "a" });
    expect(s2.cny.swaps!.map(x => cnySwapActive(s2.cny, x))).toEqual([true, true]);
    expect(holder(removeCnySwap(s2.cny, s2.cny.swaps![1].group), N5, "N")).toBe("d");
    expect(give(s1, "d", "a", "2026-12-23T02").s.cny.log.find(e => e.date === N5)!.orig).toBeUndefined();
  });
});

describe("月中人力改變", () => {
  it("新人 15 日併入：之後的日子進入下一階段；整月不變為空", () => {
    const m = base().months["202702"];
    expect(staffPhaseText(staffPhases(m))).toBe("");
    m.roster[4].flags.noStaff = true;
    m.roster[4].newUntil = 14;
    const p = staffPhases(m);
    expect([p[13].level, p[14].level, p[27].level]).toEqual([0, 1, 1]);
    expect(staffPhaseText(p)).toBe("15 日起人力 4 → 5 人");
  });
});
