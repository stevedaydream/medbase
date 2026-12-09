import { describe, it, expect } from "vitest";
import { parseCnyOrderText, addCnyNewcomer, moveCny, removeCny, nextCnyYear, addCnySwap, removeCnySwap, cnySwapActive, cnySwapNotices } from "./cnyOrder";
import { recomputeCny, duty84Dates } from "./engine/rotation";
import { emptyHolidays, inCny } from "./calendar";
import type { Person } from "./types";

const P = (id: string, name: string, order: number): Person => ({
  id, name, unit: "9A", ext: "", his: "", role: "employee", code84: "", order,
  exempt84: false, exemptCny: false, active: true,
});
// 主檔順序故意與春節順序不同，確認春節用自己的順序
const people = Array.from({ length: 17 }, (_, i) => P(`p${i + 1}`, `人${i + 1}`, 16 - i));
const cnyH = () => {
  const h = emptyHolidays();
  h.cny.push({ from: "2027-02-03", to: "2027-02-09" });
  return h;
};

describe("春節獨立輪序", () => {
  it("貼上名單：去序號、比對姓名（忽略空白）、(YYYY需值班) 標記為該年起輪", () => {
    const text = "1 人 1\n2　人2\n（2028 需值班）\n2.人2 (2028需值班)\n3、人3\n查無此人\n";
    const r = parseCnyOrderText(text, people);
    expect(r.order).toEqual(["p1", "p2", "p3"]);
    expect(r.join).toEqual({ p2: { year: "2028", lead: true } });
    expect(r.unknown).toEqual(["查無此人"]);
  });

  it("2027 過年表：#11 新人起輪 D、#2 #17 2028 才值班跳過、N＝前一天 D", () => {
    const text = people.map((p, i) => `${i + 1} ${p.name}${[2, 17].includes(i + 1) ? "(2028需值班)" : i + 1 === 11 ? "(2027需值班)" : ""}`).join("\n");
    const { order, join } = parseCnyOrderText(text, people);
    const r = recomputeCny({ lastD: { "2026": "p1" }, log: [], order, join }, people, cnyH());
    expect(r.log.map(e => `${e.date.slice(5)} D${e.D} N${e.N}`)).toEqual([
      "02-03 Dp11 Np1",
      "02-04 Dp12 Np11",
      "02-05 Dp13 Np12",
      "02-06 Dp14 Np13",
      "02-07 Dp15 Np14",
      "02-08 Dp16 Np15",
      "02-09 Dp1 Np16",
    ]);
    expect(r.order).toEqual(order); // 重算保留輪序設定
    // 2028：#2、#17 起輪（依輪序先後），之後從 #17 的下一位接
    const h = cnyH();
    h.cny.push({ from: "2028-01-25", to: "2028-01-28" });
    const r2 = recomputeCny({ lastD: { "2026": "p1" }, log: [], order, join }, people, h);
    expect(r2.log.filter(e => e.date >= "2028").map(e => e.D)).toEqual(["p2", "p17", "p1", "p3"]);
  });

  it("關病房：放假 2/4～2/10、放假前 1 天關病房 → 從 2/3 輪到 2/9，2/10 不算春節", () => {
    const text = people.map((p, i) => `${i + 1} ${p.name}${[2, 17].includes(i + 1) ? "(2028需值班)" : i + 1 === 11 ? "(2027需值班)" : ""}`).join("\n");
    const { order, join } = parseCnyOrderText(text, people);
    const h = emptyHolidays();
    h.cny.push({ from: "2027-02-04", to: "2027-02-10" });
    h.cnyCloseDays = 1;
    const r = recomputeCny({ lastD: { "2026": "p1" }, log: [], order, join }, people, h);
    expect(r.log.map(e => e.date)).toEqual(["2027-02-03", "2027-02-04", "2027-02-05", "2027-02-06", "2027-02-07", "2027-02-08", "2027-02-09"]);
    expect(r.log[0]).toMatchObject({ D: "p11", N: "p1" });
    expect(inCny(h, "2027-02-03")).toBe(true);
    expect(inCny(h, "2027-02-10")).toBe(false);
    expect(r.lastD["2027"]).toBe("p1");
  });

  it("最後一天白八的 N 挪到第一天：不論去年最後是誰，2/3 的 N 都是 2/9 的 D，每人 1D1N", () => {
    const text = people.map((p, i) => `${i + 1} ${p.name}${[2, 17].includes(i + 1) ? "(2028需值班)" : i + 1 === 11 ? "(2027需值班)" : ""}`).join("\n");
    const { order, join } = parseCnyOrderText(text, people);
    const r = recomputeCny({ lastD: { "2026": "p5" }, log: [], order, join }, people, cnyH());
    expect(r.log[0]).toMatchObject({ date: "2027-02-03", D: "p11", N: "p1" });
    expect(r.log[6]).toMatchObject({ date: "2027-02-09", D: "p1" });
    const count = (k: "D" | "N") => r.log.reduce((m, e) => m.set(e[k]!, (m.get(e[k]!) ?? 0) + 1), new Map<string, number>());
    expect([...count("D").values()].every(v => v === 1)).toBe(true);
    expect([...count("N").keys()].sort()).toEqual([...count("D").keys()].sort());
  });

  it("8-4 排除春節：放假 2/4～2/10、提前 1 天輪值，開病房的 2/10 不排 8-4", () => {
    const h = emptyHolidays();
    h.cny.push({ from: "2027-02-04", to: "2027-02-10" });
    h.cnyCloseDays = 1;
    for (const d of ["2027-02-04", "2027-02-05", "2027-02-06", "2027-02-07", "2027-02-08", "2027-02-09", "2027-02-10"]) h.days[d] = "春節";
    const dates = duty84Dates("2027-02-01", "2027-02-28", h, { log: [], removedDates: [], addedDates: [] }).map(x => x.date);
    expect(dates.filter(d => d >= "2027-02-03" && d <= "2027-02-10")).toEqual([]);
  });

  it("沒設定獨立輪序時沿用主檔順序", () => {
    const r = recomputeCny({ lastD: { "2026": "p17" }, log: [] }, people, cnyH());
    expect(r.log[0].D).toBe("p16"); // 主檔順序 p17→p16→…
  });

  it("新人排最下面：加入年度前不排；隔年第一個輪：那年第一天起輪", () => {
    const base = { lastD: { "2026": "p3" }, log: [], order: ["p1", "p2", "p3", "p4"] };
    const four = people.slice(0, 5);
    const bottom = addCnyNewcomer(base, four, "p5", "2027", "bottom");
    expect(bottom.order).toEqual(["p1", "p2", "p3", "p4", "p5"]);
    expect(recomputeCny(bottom, four, cnyH()).log.slice(0, 3).map(e => e.D)).toEqual(["p4", "p5", "p1"]);
    const late = addCnyNewcomer(base, four, "p5", "2028", "bottom");
    expect(recomputeCny(late, four, cnyH()).log.slice(0, 3).map(e => e.D)).toEqual(["p4", "p1", "p2"]);
    const lead = addCnyNewcomer(base, four, "p5", "2027", "lead");
    expect(recomputeCny(lead, four, cnyH()).log.slice(0, 3).map(e => e.D)).toEqual(["p5", "p1", "p2"]);
  });

  it("上下移動、移出、預設加入年度", () => {
    const c = { lastD: {}, log: [], order: ["a", "b", "c"], join: { c: { year: "2027", lead: false } } };
    const ps = ["a", "b", "c"].map((id, i) => P(id, id, i));
    expect(moveCny(c, ps, "b", -1).order).toEqual(["b", "a", "c"]);
    expect(moveCny(c, ps, "a", -1).order).toEqual(["a", "b", "c"]);
    expect(removeCny(c, ps, "c")).toMatchObject({ order: ["a", "b"], join: {} });
    expect(nextCnyYear([{ from: "2027-02-03" }], "2026-12-09")).toBe("2027");
    expect(nextCnyYear([{ from: "2026-02-14" }], "2026-12-09")).toBe("2027");
  });
});

describe("過年換班（super）", () => {
  const four = people.slice(0, 4);
  const base = () => {
    const h = emptyHolidays();
    h.cny.push({ from: "2027-02-03", to: "2027-02-05" });
    // D: p2 p3 p4；N: p4(第一天＝最後一天 D) p2 p3
    return { h, cny: recomputeCny({ lastD: { "2026": "p1" }, log: [], order: ["p1", "p2", "p3", "p4"] }, four, h) };
  };

  it("給別人上：那格改人、記原本的人；重算後仍保留，輪序照原本往下接", () => {
    const { h, cny } = base();
    expect(cny.log.map(e => `${e.D}/${e.N}`)).toEqual(["p2/p4", "p3/p2", "p4/p3"]);
    const c1 = addCnySwap(cny, [{ date: "2027-02-04", code: "D", from: "p3", to: "p1" }], "super", "t1");
    expect(c1.log[1]).toEqual({ date: "2027-02-04", D: "p1", N: "p2", orig: { D: "p3" } });
    const r = recomputeCny(c1, four, h);
    expect(r.log[1].D).toBe("p1");
    expect(r.lastD["2027"]).toBe("p4");
    expect(cnySwapActive(r, r.swaps![0])).toBe(true);
  });

  it("互換：兩格各給對方，取消時一起還原", () => {
    const { cny } = base();
    const c1 = addCnySwap(cny, [
      { date: "2027-02-03", code: "D", from: "p2", to: "p3" },
      { date: "2027-02-05", code: "N", from: "p3", to: "p2" },
    ], "super", "t1");
    expect(c1.log.map(e => `${e.D}/${e.N}`)).toEqual(["p3/p4", "p3/p2", "p4/p2"]);
    const c2 = removeCnySwap(c1, c1.swaps![0].group);
    expect(c2.swaps).toEqual([]);
    expect(c2.log.map(e => `${e.D}/${e.N}`)).toEqual(["p2/p4", "p3/p2", "p4/p3"]);
    expect(c2.log.every(e => !e.orig)).toBe(true);
  });

  it("擋下：那格不是 from、給同一人、同一天 D 和 N 同一人", () => {
    const { cny } = base();
    expect(() => addCnySwap(cny, [{ date: "2027-02-03", code: "D", from: "p3", to: "p1" }], "s", "t")).toThrow("不是這個人");
    expect(() => addCnySwap(cny, [{ date: "2027-02-03", code: "D", from: "p2", to: "p2" }], "s", "t")).toThrow("同一個人");
    expect(() => addCnySwap(cny, [{ date: "2027-02-03", code: "D", from: "p2", to: "p4" }], "s", "t")).toThrow("D 和 N");
  });

  it("輪序改過、那格已不是原本的人：換班失效不套用", () => {
    const { h, cny } = base();
    const c1 = addCnySwap(cny, [{ date: "2027-02-04", code: "D", from: "p3", to: "p1" }], "s", "t");
    const r = recomputeCny({ ...c1, lastD: { "2026": "p2" } }, four, h); // D 改成 p3 p4 p1
    expect(r.log[1].D).toBe("p4");
    expect(cnySwapActive(r, r.swaps![0])).toBe(false);
  });

  it("通知：接班的人與原本的人各一則", () => {
    const n = cnySwapNotices([{ date: "2027-02-04", code: "N", from: "p3", to: "p1" }], id => id.toUpperCase());
    expect(n).toEqual([
      { personId: "p1", text: "過年 2/4 的 N 改由你上（原 P3）" },
      { personId: "p3", text: "過年 2/4 的 N 已改由 P1 上" },
    ]);
  });
});
