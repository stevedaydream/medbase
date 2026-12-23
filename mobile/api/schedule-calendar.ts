import { createHash, createHmac, randomBytes } from "node:crypto";
import { callGas, json } from "./_lib/gas.js";
import { verifyToken } from "./_lib/token.js";

const HEX = /^[a-f0-9]{64}$/;
const FEED_KEY = /^([a-f0-9]{64})\.([a-f0-9]{64})$/;
const digestOf = (value: string) => createHash("sha256").update(value).digest("hex");

function selectorFor(his: string): string {
  // 使用 GAS 金鑰，輪替時也會讓 GAS 驗證的手機指紋失效。
  const secret = process.env.GAS_API_KEY;
  if (!secret) throw new Error("缺少 GAS_API_KEY");
  return createHmac("sha256", secret).update("medbase:schedule-calendar:v1\0").update(his).digest("hex");
}

/** iCalendar 的 TEXT 跳脫及 75 octet 換行，避免中文字節被切開。 */
function calendarText(value: string): string {
  return value.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, "")
    .replace(/\\/g, "\\\\").replace(/\r\n|\r|\n/g, "\\n").replace(/[;,]/g, "\\$&");
}

function fold(line: string): string {
  let out = "", width = 0;
  for (const ch of line) {
    const bytes = Buffer.byteLength(ch);
    if (width + bytes > 75) { out += "\r\n "; width = 1; }
    out += ch;
    width += bytes;
  }
  return out;
}

export interface CalendarMonth { ym: string; version: string; days: string[] }

export function makeCalendar(selector: string, months: CalendarMonth[]): string {
  const lines = [
    "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//MedBase//My Schedule//ZH-TW",
    "CALSCALE:GREGORIAN", "X-WR-CALNAME:MedBase 我的班表",
  ];
  const dateStamp = (d: Date) => d.toISOString().slice(0, 10).replace(/-/g, "");
  for (const { ym, version, days } of months) {
    if (!/^\d{4}(0[1-9]|1[0-2])$/.test(ym)) throw new Error("無效的班表月份");
    const year = Number(ym.slice(0, 4)), month = Number(ym.slice(4));
    const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
    if (!Array.isArray(days) || days.length !== last || days.some(day => typeof day !== "string")) {
      throw new Error("無效的班表內容");
    }
    const modified = new Date(version).toISOString().replace(/[-:]|\.\d{3}/g, "");
    for (const [index, summary] of days.entries()) {
      if (!summary) continue;
      const start = dateStamp(new Date(Date.UTC(year, month - 1, index + 1)));
      const end = dateStamp(new Date(Date.UTC(year, month - 1, index + 2)));
      lines.push("BEGIN:VEVENT", `UID:${start}-${selector}@medbase`, `DTSTAMP:${modified}`,
        `LAST-MODIFIED:${modified}`, `DTSTART;VALUE=DATE:${start}`, `DTEND;VALUE=DATE:${end}`,
        `SUMMARY:${calendarText(summary)}`, "TRANSP:TRANSPARENT", "END:VEVENT");
    }
  }
  return [...lines, "END:VCALENDAR"].map(fold).join("\r\n") + "\r\n";
}

export async function GET(request: Request): Promise<Response> {
  const key = new URL(request.url).searchParams.get("key") ?? "";
  const match = FEED_KEY.exec(key);
  const headers = { "Cache-Control": "private, no-store", "Content-Type": "text/plain; charset=utf-8" };
  const unavailable = () => new Response("班表暫時無法讀取", { status: 503, headers });
  const missing = () => new Response("訂閱連結無效或已停用", { status: 404, headers });
  if (!match) return missing();
  try {
    const [, selector, secret] = match;
    const data = await callGas({ action: "scheduleCalendarRead", selector, digest: digestOf(secret) });
    if (!data.ok) return data.code === "NOT_FOUND" ? missing() : unavailable();
    if (!Array.isArray(data.months)) return unavailable();
    return new Response(makeCalendar(selector, data.months as CalendarMonth[]), {
      headers: { ...headers, "Content-Type": "text/calendar; charset=utf-8", "Content-Disposition": 'inline; filename="medbase-schedule.ics"' },
    });
  } catch {
    return unavailable();
  }
}

export async function HEAD(request: Request): Promise<Response> {
  const result = await GET(request);
  return new Response(null, { status: result.status, headers: result.headers });
}

export async function POST(request: Request): Promise<Response> {
  const user = await verifyToken((request.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, ""));
  if (!user?.his || !user.fp) return json({ ok: false, code: "AUTH", error: "請重新登入" }, { status: 401 });
  const operation = (await request.json().catch(() => null))?.action;
  if (operation !== "status" && operation !== "create" && operation !== "revoke") {
    return json({ ok: false, error: "不允許的操作" }, { status: 400 });
  }
  try {
    const selector = selectorFor(user.his);
    const secret = operation === "create" ? randomBytes(32).toString("hex") : "";
    const data = await callGas({
      action: "scheduleCalendarSettings", operation, selector,
      ...(secret ? { digest: digestOf(secret) } : {}),
      _mobile: { his: user.his, fp: user.fp },
    });
    if (data.code === "MOBILE_AUTH") return json({ ok: false, code: "AUTH", error: "請重新登入" }, { status: 401 });
    if (data.code === "FORBIDDEN") return json({ ok: false, error: data.error }, { status: 403 });
    if (data.ok && typeof data.active === "boolean") {
      return json({ ok: true, active: data.active, ...(secret ? { key: `${selector}.${secret}` } : {}) });
    }
  } catch { /* 訂閱憑證不寫入伺服器應用程式記錄 */ }
  return json({ ok: false, error: "暫時無法管理行事曆訂閱，請稍後再試" }, { status: 503 });
}
