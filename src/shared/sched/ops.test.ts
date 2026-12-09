import { describe, it, expect } from "vitest";
import {
  opRecompute, opStartMonth, opPublish, opRevert, opCreateSwap, opDeleteSwap, lockDecision, cellChangeNotices, opEditCells,
  applyToState, opAddPrefillSwap, opRemovePrefillSwap, prefillSwapCells, opEnsureMonths, opReopen, reopenLoss, monthWindow, isEmptyPatch, type OpsState,
  buildEst, staleEsts, withStaleEsts,
} from "./ops";
import { newMonthFrom } from "./engine/prefill";
import { DEFAULT_SHIFTS, DEFAULT_QUOTA_ITEMS, DEFAULT_RULES, emptyFlags, emptyMonth, type Person } from "./types";
import { emptyHolidays } from "./calendar";

const P = (id: string, order: number): Person => ({
  id, name: id.toUpperCase(), unit: "9A", ext: "", his: id, role: "employee", code84: "", order,
  exempt84: false, exemptCny: false, active: true,
});

function base(): OpsState {
  const people = ["a", "b", "c", "d", "e"].map(P);
  const oct = { ...emptyMonth("202610"), status: "published" as const, publishedAt: "2026-09-01T00:00:00Z", imported: true };
  oct.roster = people.map(p => ({ personId: p.id, flags: emptyFlags() }));
  oct.weekend.end = { wkN: "a", satD: "b", sunD: "c" };
  for (const it of DEFAULT_QUOTA_ITEMS) oct.markers[it.id] = { v: "a", x: "b" };
  return {
    people, shifts: DEFAULT_SHIFTS, quotaItems: DEFAULT_QUOTA_ITEMS, rules: DEFAULT_RULES, debts: [],
    holidays: emptyHolidays(), holidayDuty: {}, duty84: { log: [], removedDates: [], addedDates: [] }, cny: { lastD: {}, log: [] },
    months: { "202610": oct, "202611": newMonthFrom(oct, "202611") }, prebooks: { "202611": { ym: "202611", cells: {} } },
  };
}
const NOW = "2026-10-01T00:00:00.000Z";

describe("ops", () => {
  it("opRecompute：預填、V 交接、est 文件與系統紀錄", () => {
    const p = opRecompute(base(), "202611", "測試", NOW);
    expect(p.months.map(m => m.ym)).toEqual(["202611"]);
    expect(p.months[0].markers.D.v).toBe("c");
    expect(Object.keys(p.prebooks.find(x => x.ym === "202611")!.cells).length).toBeGreaterThan(0);
    expect(p.ests.map(e => [e.ym, e.status])).toEqual([["202611", "open"]]);
    expect(p.ests[0].offSlots.length).toBe(30);
    expect(p.logs[0]).toMatchObject({ scope: "202611", action: "重新計算預填", actor: "system" });
  });

  it("est 的 members 含整月新人（沒有配額也能在手機預班），不含本月非在職者", () => {
    const s = base();
    const m = s.months["202611"];
    s.months["202611"] = { ...m, roster: m.roster.map(r =>
      r.personId === "e" ? { ...r, flags: { ...r.flags, noStaff: true } }
      : r.personId === "d" ? { ...r, flags: { ...r.flags, active: false } } : r) };
    const e = buildEst(s, s.months["202611"], NOW);
    expect(e.members).toEqual(["a", "b", "c", "e"]);
    expect("e" in e.quotas).toBe(false);
  });

  it("舊格式 est（沒有 members）的開放月份會補算；已是新格式的不動", () => {
    let s = base();
    s = applyToState(s, opRecompute(s, "202611", "x", NOW));
    const fresh = buildEst(s, s.months["202611"], NOW);
    const { members: _drop, ...old } = fresh;
    expect(staleEsts(s, { "202611": old }, NOW).map(e => e.ym)).toEqual(["202611"]);
    expect(staleEsts(s, { "202611": fresh }, NOW)).toEqual([]);
    const p = withStaleEsts(s, { ...opEnsureMonths(s, new Date(2026, 9, 1), "x", NOW), ests: [] }, { "202611": old }, NOW);
    expect(p.ests.some(e => e.ym === "202611" && e.members?.length === 5)).toBe(true);
  });

  it("開始排班 → 發布（通知全體、定案）→ 期限內退回", () => {
    let s = base();
    s = applyToState(s, opRecompute(s, "202611", "x", NOW));
    const st = opStartMonth(s, "202611", false, "排班者", NOW);
    expect(st.months[0].status).toBe("scheduling");
    s = applyToState(s, st);
    const pub = opPublish(s, "202611", 3, "排班者", NOW);
    expect(pub.months[0]).toMatchObject({ status: "published", publishedAt: NOW });
    expect(pub.months[0].frozenQuotas).toBeTruthy();
    expect(pub.notices.map(n => n.personId).sort()).toEqual(["a", "b", "c", "d", "e"]);
    expect(pub.logs[0].detail).toContain("仍有 3 項");
    // 空格補上：平日 S1、週六 H3，週日不補；退回時還原成空白
    const pm = pub.months[0];
    const blanks = st.months[0].roster.flatMap(r => (st.months[0].schedule[r.personId] ?? []).map((v, i) => ({ id: r.personId, d: i + 1, v })).filter(x => !x.v));
    const wd = blanks.find(x => new Date(2026, 10, x.d).getDay() === 3)!; // 週三
    expect(pm.schedule[wd.id][wd.d - 1]).toBe("S1");
    const sat = blanks.find(x => new Date(2026, 10, x.d).getDay() === 6);
    if (sat) expect(pm.schedule[sat.id][sat.d - 1]).toBe("H3");
    const sun = blanks.find(x => new Date(2026, 10, x.d).getDay() === 0);
    if (sun) expect(pm.schedule[sun.id][sun.d - 1]).toBe("");
    expect(pm.blankFilled!.length).toBeGreaterThan(0);
    expect(pub.logs[0].detail).toContain("空格補 S1／H3");
    s = applyToState(s, pub);
    const rv = opRevert(s, "202611", "x", "2026-10-02T00:00:00.000Z").months[0];
    expect(rv.schedule[wd.id][wd.d - 1]).toBe("");
    expect(rv.blankFilled).toBeUndefined();
    expect(opRevert(s, "202611", "x", "2026-10-02T00:00:00.000Z").months[0].status).toBe("scheduling");
    expect(() => opRevert(s, "202611", "x", "2026-10-04T00:00:00.000Z")).toThrow("已超過可退回期限");
  });

  it("換班與刪除換班", () => {
    let s = base();
    s.months["202611"] = { ...s.months["202611"], status: "scheduling" };
    s.months["202611"].schedule = { a: Array(30).fill(""), b: Array(30).fill("") };
    s.months["202611"].schedule.a[2] = "D";
    const p = opCreateSwap(s, "202611", 3, "a", "b", "", "x", NOW);
    expect([p.months[0].schedule.a[2], p.months[0].schedule.b[2]]).toEqual(["", "D"]);
    s = applyToState(s, p);
    const back = opDeleteSwap(s, "202611", p.months[0].swaps![0].id, "x");
    expect([back.months[0].schedule.a[2], back.months[0].schedule.b[2]]).toEqual(["D", ""]);
  });

  it("排班鎖判斷", () => {
    const lock = { his: "x", name: "X", machine: "m1", at: "2026-10-01T00:00:00Z" };
    const t = new Date("2026-10-01T01:00:00Z").getTime();
    expect(lockDecision(null, "m2", t, false).ok).toBe(true);
    expect(lockDecision(lock, "m1", t, false)).toEqual({ ok: true, takeover: false, stale: false });
    expect(lockDecision(lock, "m2", t, false).ok).toBe(false);
    expect(lockDecision(lock, "m2", t, true)).toEqual({ ok: true, takeover: true, stale: false });
    expect(lockDecision(lock, "m2", t + 12 * 3600_000, false)).toEqual({ ok: true, takeover: true, stale: true });
  });

  it("格子異動通知：不通知自己", () => {
    const n = cellChangeNotices("published", "202611", [{ personId: "a", day: 5, from: "D", to: "OFF" }, { personId: "b", day: 5, from: "", to: "D" }], "b", "病假", NOW);
    expect(n.map(x => [x.personId, x.text])).toEqual([["a", "11/5 你的班 D→OFF：病假"]]);
  });
});

describe("opEditCells", () => {
  const o = { actor: "排班乙", actorPersonId: "b", actorHis: "222", now: NOW };
  it("預班：代登別人會通知本人，系統預填不可改", () => {
    let s = base();
    s = applyToState(s, opRecompute(s, "202611", "x", NOW));
    const sysKey = Object.entries(s.prebooks["202611"].cells).find(([, c]) => c.src === "sys")![0];
    const [sysPid, sysDay] = sysKey.split("|");
    const p = opEditCells(s, "202611", "pre", [{ personId: "a", day: 10, value: "OFF" }, { personId: sysPid, day: Number(sysDay), value: "OFF" }], o);
    const pb = p.prebooks[0];
    expect(pb.cells["a|10"]).toMatchObject({ v: "OFF", src: "emp", by: "222" });
    expect(pb.cells[sysKey].src).toBe("sys");
    expect(p.notices.map(n => n.personId)).toEqual(["a"]);
  });
  it("排班中：改格更新 X；已發布：必填原因、寫異動紀錄並通知", () => {
    let s = base();
    s = applyToState(s, opRecompute(s, "202611", "x", NOW));
    s = applyToState(s, opStartMonth(s, "202611", false, "x", NOW));
    const p = opEditCells(s, "202611", "sched", [{ personId: "a", day: 2, value: "D" }], o);
    expect(p.months[0].schedule.a[1]).toBe("D");
    expect(p.logs[0].action).toBe("排班改格");
    s = applyToState(s, opPublish(applyToState(s, p), "202611", 0, "x", NOW));
    expect(() => opEditCells(s, "202611", "sched", [{ personId: "a", day: 3, value: "OFF" }], o)).toThrow("原因");
    const q = opEditCells(s, "202611", "sched", [{ personId: "a", day: 3, value: "OFF" }], { ...o, reason: { text: "病假", approved: true } });
    expect(q.months[0].changeLog![0]).toMatchObject({ personId: "a", day: 3, to: "OFF", reason: "病假", approved: true });
    expect(q.notices[0].text).toContain("病假");
  });
});

describe("輪序起點手動指定", () => {
  it("vOverride 優先於上月交接，重算時不被蓋掉；清除後恢復交接", () => {
    const s = base();
    s.months["202611"] = { ...s.months["202611"], vOverride: { D: "e" } };
    const p = opRecompute(s, "202611", "x", NOW);
    expect(p.months.find(m => m.ym === "202611")!.markers.D.v).toBe("e");
    expect(p.months.find(m => m.ym === "202611")!.markers.N.v).toBe("c");
    const s2 = base();
    expect(opRecompute(s2, "202611", "x", NOW).months.find(m => m.ym === "202611")!.markers.D.v).toBe("c");
  });
  it("weekendFirst：指定本月週末 N 從 d 開始", () => {
    const s = base();
    s.months["202611"] = { ...s.months["202611"], weekendFirst: { wkN: "d" } };
    s.duty84 = { ...s.duty84, removedDates: ["2026-11-01"] }; // 避開 11/1 連值 N 撞 8-4（另有測試）
    const p = opRecompute(s, "202611", "x", NOW);
    const cells = p.prebooks.find(x => x.ym === "202611")!.cells;
    // 11/7 是本月第一個完整週末（11/1 週日接上月週六 N）
    expect(cells["d|7"]?.v).toBe("N");
    expect(cells["d|8"]?.v).toBe("N");
  });
});

describe("預填換人", () => {
  it("週末 N 兩天一起換給別人；下一個週末的輪序不受影響；開始排班轉成換班紀錄", () => {
    let s = base();
    s = applyToState(s, opRecompute(s, "202611", "x", NOW));
    const nOf = (st: OpsState, d: number) => Object.entries(st.prebooks["202611"].cells).find(([k, c]) => k.endsWith(`|${d}`) && c.v === "N" && c.src === "sys")?.[0].split("|")[0];
    const from = nOf(s, 7)!;
    const next = nOf(s, 14);
    const cells = prefillSwapCells(s, "202611", from, 7);
    expect(cells).toEqual([{ day: 7, code: "N" }, { day: 8, code: "N" }]);
    const to = ["a", "b", "c", "d", "e"].find(x => x !== from && !["7", "8"].some(d => { const c = s.prebooks["202611"].cells[`${x}|${d}`]; return c?.src === "sys" && !c.auto; }))!;
    const p = opAddPrefillSwap(s, "202611", from, to, cells, "長假", "排班者", NOW);
    expect(p.notices.map(n => n.personId).sort()).toEqual([from, to].sort());
    s = applyToState(s, p);
    expect([nOf(s, 7), nOf(s, 8)]).toEqual([to, to]);
    expect(nOf(s, 14)).toBe(next);
    const st = opStartMonth(s, "202611", false, "x", NOW);
    expect(st.months[0].swaps!.filter(w => w.note === "長假").map(w => [w.day, w.a, w.b, w.aCode, w.bCode]))
      .toEqual([[7, from, to, "N", ""], [8, from, to, "N", ""]]);
    const back = applyToState(s, opRemovePrefillSwap(s, "202611", p.months[0].prefillSwaps![0].group, "x", NOW));
    expect(nOf(back, 7)).toBe(from);
  });
  it("週末 N 只換其中一天：另一天仍由原本的人上，輪序不受影響", () => {
    let s = base();
    s = applyToState(s, opRecompute(s, "202611", "x", NOW));
    const nOf = (st: OpsState, d: number) => Object.entries(st.prebooks["202611"].cells).find(([k, c]) => k.endsWith(`|${d}`) && c.v === "N" && c.src === "sys")?.[0].split("|")[0];
    const from = nOf(s, 8)!;
    const next = nOf(s, 14);
    const to = ["a", "b", "c", "d", "e"].find(x => x !== from && !["7", "8"].some(d => { const c = s.prebooks["202611"].cells[`${x}|${d}`]; return c?.src === "sys" && !c.auto; }))!;
    s = applyToState(s, opAddPrefillSwap(s, "202611", from, to, [{ day: 8, code: "N" }], "", "x", NOW));
    expect([nOf(s, 7), nOf(s, 8)]).toEqual([from, to]);
    expect(nOf(s, 14)).toBe(next);
  });
  it("接手的人被旗標排除或當天已有預填：照樣換人，記下注意事項", () => {
    let s = base();
    s.months["202611"].roster.find(r => r.personId === "e")!.flags.noN = true;
    s = applyToState(s, opRecompute(s, "202611", "x", NOW));
    const from = Object.entries(s.prebooks["202611"].cells).find(([k, c]) => k.endsWith("|7") && c.v === "N")![0].split("|")[0];
    const p1 = opAddPrefillSwap(s, "202611", from, "e", [{ day: 7, code: "N" }], "長假", "x", NOW);
    expect(p1.months[0].prefillSwaps![0].note).toBe("長假；注意：設定不排 N");
    expect(p1.logs[0].detail).toContain("注意：設定不排 N");
    const dPerson = Object.entries(s.prebooks["202611"].cells).find(([k, c]) => k.endsWith("|7") && c.v === "D")![0].split("|")[0];
    const p2 = opAddPrefillSwap(s, "202611", from, dPerson, [{ day: 7, code: "N" }], "", "x", NOW);
    expect(p2.months[0].prefillSwaps![0].note).toContain("已有系統預填 D");
  });
});

describe("自動維持開放範圍（ADR-020）", () => {
  const TODAY = new Date(2026, 9, 2); // 2026-10-02 → 範圍 202611–202704，近期 202611、202612、202701
  const prefilledCells = (st: OpsState, ym: string) => Object.values(st.prebooks[ym]?.cells ?? {}).filter(c => c.src === "sys").length;

  it("範圍：下個月起 6 個月，前 3 個月為近期；跨年正確", () => {
    expect(monthWindow(TODAY)).toEqual({ near: ["202611", "202612", "202701"], far: ["202702", "202703", "202704"] });
    expect(monthWindow(new Date(2026, 11, 31)).near).toEqual(["202701", "202702", "202703"]);
  });

  it("建立缺少的月份為遠期、不預填；已預填的月份不受影響；再跑一次沒有變動", () => {
    let s = base();
    s = applyToState(s, opRecompute(s, "202611", "x", NOW));
    const p = opEnsureMonths(s, TODAY, "排班者", NOW);
    s = applyToState(s, p);
    expect(Object.keys(s.months).sort()).toEqual(["202610", "202611", "202612", "202701", "202702", "202703", "202704"]);
    // 202612、202701 位於近期：建立後立即預填
    for (const ym of ["202612", "202701"]) {
      expect(s.months[ym].prefilled).toBe(true);
      expect(prefilledCells(s, ym)).toBeGreaterThan(0);
    }
    for (const ym of ["202702", "202703", "202704"]) {
      expect(s.months[ym].prefilled).toBe(false);
      expect(prefilledCells(s, ym)).toBe(0);
      expect(p.ests.find(e => e.ym === ym)?.prefilled).toBe(false);
    }
    expect(s.months["202611"].prefilled).toBeUndefined();
    expect(p.logs.filter(l => l.action === "自動建立月份").map(l => l.scope)).toEqual(["202612", "202701", "202702", "202703", "202704"]);
    expect(isEmptyPatch(opEnsureMonths(s, TODAY, "排班者", NOW))).toBe(true);
  });

  it("遠期名單跟著最近的已預填月份；停用的人移出", () => {
    let s = base();
    s = applyToState(s, opEnsureMonths(s, TODAY, "x", NOW));
    s.months["202701"] = { ...s.months["202701"], roster: s.months["202701"].roster.filter(r => r.personId !== "e") };
    s.people = s.people.map(p => p.id === "d" ? { ...p, active: false } : p);
    s = applyToState(s, opEnsureMonths(s, TODAY, "x", NOW));
    expect(s.months["202704"].roster.map(r => r.personId)).toEqual(["a", "b", "c"]);
    // 已預填但仍開放預班的近期月份也移出停用的人
    expect(s.months["202701"].roster.map(r => r.personId)).toEqual(["a", "b", "c"]);
  });

  it("停用的人：開放中的月份移出、新月份不帶入；已開始排班的月份保留；本月非在職（支援）照舊沿用", () => {
    let s = base();
    s = applyToState(s, opEnsureMonths(s, TODAY, "x", NOW));
    // b 本月「在職9A」取消（外派支援），d 在人員主檔停用（離職／留職停薪）
    const m = s.months["202612"];
    s.months["202612"] = { ...m, roster: m.roster.map(r => r.personId === "b" ? { ...r, flags: { ...r.flags, active: false } } : r) };
    s.months["202611"] = { ...s.months["202611"], status: "scheduling" };
    s.people = s.people.map(p => p.id === "d" ? { ...p, active: false } : p);
    // 刪掉最後一個月，讓它重新由上個月建立
    delete s.months["202704"];
    const p = opEnsureMonths(s, TODAY, "x", NOW);
    s = applyToState(s, p);
    expect(s.months["202611"].roster.map(r => r.personId)).toContain("d");
    expect(s.months["202612"].roster.map(r => r.personId)).not.toContain("d");
    expect(s.months["202704"].roster.map(r => r.personId)).not.toContain("d");
    expect(s.months["202612"].roster.find(r => r.personId === "b")?.flags.active).toBe(false);
    expect(p.logs.some(l => l.scope === "202612" && l.action === "移除停用人員")).toBe(true);
    expect(isEmptyPatch(opEnsureMonths(s, TODAY, "x", NOW))).toBe(true);
  });

  it("月份進入近期時第一次預填：覆蓋員工預約並通知", () => {
    let s = base();
    s = applyToState(s, opEnsureMonths(s, TODAY, "x", NOW));
    expect(s.months["202702"].prefilled).toBe(false);
    // 遠期先登記整月休假，進入近期後輪序一定會覆蓋到
    const cells: Record<string, { v: string; src: "emp"; by: string; at: string }> = {};
    for (let d = 1; d <= 28; d++) cells[`a|${d}`] = { v: "OFF", src: "emp", by: "a", at: NOW };
    s.prebooks["202702"] = { ym: "202702", cells };
    const p = opEnsureMonths(s, new Date(2026, 11, 1), "x", NOW);
    s = applyToState(s, p);
    expect(s.months["202702"].prefilled).toBe(true);
    expect(prefilledCells(s, "202702")).toBeGreaterThan(0);
    expect(p.notices.some(n => n.personId === "a")).toBe(true);
    expect(p.logs.some(l => l.scope === "202702" && l.action === "進入近期")).toBe(true);
    expect(Object.keys(s.months)).toContain("202705");
  });

  it("沒有任何月份時不動作；遠期月份不能開始排班", () => {
    expect(isEmptyPatch(opEnsureMonths({ ...base(), months: {}, prebooks: {} }, TODAY, "x", NOW))).toBe(true);
    const s = applyToState(base(), opEnsureMonths(base(), TODAY, "x", NOW));
    expect(() => opStartMonth(s, "202702", true, "x", NOW)).toThrow("遠期月份");
  });
});

describe("退回開放預班（ADR-020）", () => {
  it("捨棄排班層與換班、保留預填換人、通知全體並重算", () => {
    let s = base();
    s = applyToState(s, opRecompute(s, "202611", "x", NOW));
    s = applyToState(s, opStartMonth(s, "202611", false, "x", NOW));
    s = applyToState(s, opEditCells(s, "202611", "sched", [{ personId: "a", day: 2, value: "D" }, { personId: "b", day: 3, value: "N" }], { actor: "x", actorPersonId: null, actorHis: "", now: NOW }));
    s = applyToState(s, opCreateSwap(s, "202611", 4, "a", "b", "", "x", NOW));
    expect(reopenLoss(s, "202611")).toBeGreaterThanOrEqual(2);
    const p = opReopen(s, "202611", "排班者", NOW);
    const m = p.months.find(x => x.ym === "202611")!;
    expect(m).toMatchObject({ status: "open", schedule: {}, swaps: [], startedAt: null });
    expect(m.markers.D?.v).toBe("c"); // 重算後 V 交接回來
    expect(p.notices.map(n => n.personId).sort()).toEqual(["a", "b", "c", "d", "e"]);
    expect(p.logs[0]).toMatchObject({ action: "退回開放預班", actor: "排班者" });
    expect(p.ests.find(e => e.ym === "202611")?.status).toBe("open");
  });
  it("不在排班中、或下個月已開始排班時不可退回", () => {
    let s = base();
    expect(() => opReopen(s, "202611", "x", NOW)).toThrow("不在排班中");
    s = applyToState(s, opRecompute(s, "202611", "x", NOW));
    s = applyToState(s, opStartMonth(s, "202611", false, "x", NOW));
    s.months["202612"] = { ...newMonthFrom(s.months["202611"], "202612"), status: "scheduling" };
    expect(() => opReopen(s, "202611", "x", NOW)).toThrow("已開始排班");
  });
});
