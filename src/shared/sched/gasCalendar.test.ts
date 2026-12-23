import { readFileSync } from "node:fs";
import vm from "node:vm";
import { describe, expect, it } from "vitest";

function setup() {
  const props = new Map([["API_KEY", "server-key"]]);
  const password = { value: "password" };
  const people = [
    { id: "1", his: "alice", name: "甲", unit: "9A", active: true },
    { id: "2", his: "bob", name: "乙", unit: "9B", active: true },
  ];
  const sheets = new Map([
    ["Schedule_202702", [["姓名"], ["A甲", "D"], ["乙", "N"]]],
    ["Schedule_202703", [["姓名"], ["甲", "OFF"]]],
  ]);
  const ss = {
    getSheetByName: (name: string) => sheets.get(name),
    getSpreadsheetTimeZone: () => "Asia/Taipei",
  };
  const ctx = vm.createContext({
    SpreadsheetApp: { getActiveSpreadsheet: () => ss },
    Utilities: { formatDate: () => "202702" },
    PropertiesService: { getScriptProperties: () => ({
      getProperty: (name: string) => props.get(name),
      setProperty: (name: string, value: string) => props.set(name, value),
      deleteProperty: (name: string) => props.delete(name),
    }) },
  });
  vm.runInContext(readFileSync("gas/scheduler.gs", "utf8"), ctx);
  Object.assign(ctx, {
    json: (value: unknown) => value,
    _withLock: (fn: () => unknown) => fn(),
    _findPhysicianByHis: (_ss: unknown, his: string) => his === "alice" ? { his_password: password.value } : null,
    _mobileFp: (his: string, pass: string) => `${his}:${pass}`,
    _mobileAccess: () => ({ features: [] }),
    _getConfigValue: () => "",
    _schSheet: () => undefined,
    _schReadAll: () => ({
      people: { json: JSON.stringify(people) },
      holidays: { json: JSON.stringify({ days: { "2027-02-02": "節日" }, workdays: ["2027-02-06"] }) },
      shifts: { json: JSON.stringify([{ code: "D", name: "白班" }]) },
    }),
    _readScheduleValues: (sheet: string[][]) => sheet,
    _scheduleVersion: () => "2027-02-01T00:00:00.000Z",
  });
  const selector = "a".repeat(64), digest = "b".repeat(64);
  const req = (body: object) => ctx.doPost({ postData: { contents: JSON.stringify(body) } });
  const manage = (operation: string, hash = digest) => req({
    api_key: "server-key", action: "scheduleCalendarSettings", selector, digest: hash, operation,
    _mobile: { his: "alice", fp: "alice:password" },
  });
  const feed = (hash = digest) => req({ api_key: "server-key", action: "scheduleCalendarRead", selector, digest: hash });
  return { req, manage, feed, selector, digest, password, sheets, people };
}

describe("GAS 只分享本人的已發布班表", () => {
  it("必須使用 GAS 金鑰和已驗證手機身分來建立訂閱", () => {
    const { req, selector, digest } = setup();
    expect(req({ action: "scheduleCalendarRead", selector, digest }).code).toBe("UNAUTHORIZED");
    expect(req({ action: "scheduleCalendarSettings", api_key: "server-key", selector, digest, operation: "create" }).code)
      .toBe("FORBIDDEN");
  });

  it("用已發布的新班表跨月更新，不包含其他人，且套用空白及補班日規則", () => {
    const { manage, feed, sheets } = setup();
    expect(manage("create")).toEqual({ ok: true, active: true });
    const result = feed();
    expect(result.months.map((m: { ym: string }) => m.ym)).toEqual(["202702", "202703"]);
    expect(result.months[0].days.slice(0, 7)).toEqual(["白班 D", "", "正常班 S1", "正常班 S1", "正常班 S1", "正常班 S1", ""]);
    expect(result.months[1].days[0]).toBe("休假 OFF");
    expect(JSON.stringify(result)).not.toMatch(/甲|乙|alice|bob/);
    sheets.get("Schedule_202702")![1][1] = "OFF";
    expect(feed().months[0].days[0]).toBe("休假 OFF");
  });

  it("重新產生、停用和換密碼後停止舊連結；同名時不回傳班表", () => {
    const { manage, feed, password, people } = setup();
    const next = "c".repeat(64);
    manage("create");
    expect(manage("status").active).toBe(true);
    manage("create", next);
    expect(feed().code).toBe("NOT_FOUND");
    expect(feed(next).ok).toBe(true);
    people.push({ id: "3", his: "carol", name: "甲", unit: "9B", active: true });
    expect(feed(next).code).toBe("AMBIGUOUS");
    people.pop();
    password.value = "changed";
    expect(feed(next).code).toBe("NOT_FOUND");
    password.value = "password";
    expect(manage("revoke").active).toBe(false);
    expect(feed(next).code).toBe("NOT_FOUND");
  });
});
