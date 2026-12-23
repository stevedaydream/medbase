import { createHash } from "node:crypto";
import { describe, expect, it, vi, afterEach } from "vitest";
import { GET, HEAD, POST, makeCalendar } from "../schedule-calendar";
import { signToken } from "../_lib/token";
import { callGas } from "../_lib/gas";

vi.mock("../_lib/gas", async importOriginal => ({
  ...(await importOriginal<typeof import("../_lib/gas")>()),
  callGas: vi.fn(),
}));

const selector = "a".repeat(64);
const key = `${selector}.${"b".repeat(64)}`;
const url = "https://test.example/api/schedule-calendar.ics";
const month = (title: string, version = "2027-01-02T03:04:05.000Z") => ({
  ym: "202712", version, days: [...Array<string>(30).fill(""), title],
});

afterEach(() => {
  vi.resetAllMocks();
  vi.unstubAllEnvs();
});

describe("我的班表 iCalendar", () => {
  it("調班時保留事件 UID；跨年全天事件的結束日在次日", () => {
    const before = makeCalendar(selector, [month("白班 D")]);
    const after = makeCalendar(selector, [month("休假 OFF", "2027-01-03T03:04:05.000Z")]);
    const uid = `UID:20271231-${selector}@medbase`;
    const unfold = (s: string) => s.replace(/\r\n /g, "");
    expect(unfold(before)).toContain(uid);
    expect(unfold(after)).toContain(uid);
    expect(after).toContain("DTSTART;VALUE=DATE:20271231\r\nDTEND;VALUE=DATE:20280101");
    expect(after).toContain("LAST-MODIFIED:20270103T030405Z");
    expect(after).toContain("SUMMARY:休假 OFF");
  });

  it("班別文字不能插入 iCalendar 欄位，長中文每行以 byte 計算", () => {
    const content = makeCalendar(selector, [month(`${"班".repeat(80)},;\r\nATTENDEE:其他人`)]);
    expect(content.split("\r\n").every(line => Buffer.byteLength(line) <= 75)).toBe(true);
    expect(content.replace(/\r\n /g, "")).toContain("\\,\\;\\nATTENDEE:其他人");
    expect(content).not.toContain("\r\nATTENDEE:");
  });

  it("拒絕公開請求發行連結；核發時只相信登入憑證且不把私密部分交給 GAS", async () => {
    vi.stubEnv("TOKEN_SECRET", "test-only-secret-value".repeat(3));
    vi.stubEnv("GAS_API_KEY", "test-only-gas-key".repeat(3));
    expect((await POST(new Request(url, { method: "POST" }))).status).toBe(401);
    expect(callGas).not.toHaveBeenCalled();
    const token = await signToken({ his: "alice", fp: "fingerprint", name: "本人" });
    vi.mocked(callGas).mockResolvedValue({ ok: true, active: true });
    const response = await POST(new Request(url, {
      method: "POST", headers: { authorization: `Bearer ${token}` },
      body: JSON.stringify({ action: "create", his: "bob", selector, group: "OTHER" }),
    }));
    const data = await response.json();
    const [issuedSelector, secret] = data.key.split(".");
    expect(response.ok).toBe(true);
    expect(issuedSelector).not.toBe(selector);
    expect(callGas).toHaveBeenCalledWith({
      action: "scheduleCalendarSettings", operation: "create", selector: issuedSelector,
      digest: createHash("sha256").update(secret).digest("hex"),
      _mobile: { his: "alice", fp: "fingerprint" },
    });
  });

  it("停用連結回 404，讀取失敗回 503，成功只回 iCalendar 且不快取", async () => {
    expect((await GET(new Request(url))).status).toBe(404);
    expect(callGas).not.toHaveBeenCalled();
    const request = new Request(`${url}?key=${key}&his=bob`);
    vi.mocked(callGas).mockResolvedValueOnce({ ok: false, code: "NOT_FOUND" })
      .mockResolvedValueOnce({ ok: false, code: "AMBIGUOUS" })
      .mockResolvedValue({ ok: true, months: [month("白班 D")] });
    expect((await GET(request)).status).toBe(404);
    expect((await GET(request)).status).toBe(503);
    const result = await GET(request);
    expect(result.headers.get("content-type")).toContain("text/calendar");
    expect(result.headers.get("cache-control")).toContain("no-store");
    expect(await result.text()).toContain("SUMMARY:白班 D");
    const probe = await HEAD(request);
    expect(probe.headers.get("content-type")).toContain("text/calendar");
    expect(await probe.text()).toBe("");
    expect(callGas).toHaveBeenLastCalledWith({
      action: "scheduleCalendarRead", selector,
      digest: createHash("sha256").update("b".repeat(64)).digest("hex"),
    });
  });
});
