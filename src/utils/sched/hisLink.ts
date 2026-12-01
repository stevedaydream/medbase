/**
 * 排班人員主檔的 HIS 帳號以通訊錄為準：登入（桌機、手機）都用通訊錄的帳號密碼驗證，
 * 主檔只記帳號，用來對應排班身分。
 */
export interface DirEntry { name: string; his: string; hasPw: boolean }

export type HisStatus =
  | { kind: "ok"; dirName: string }
  | { kind: "empty" }
  | { kind: "missing" }       // 通訊錄沒有這個帳號：無法登入
  | { kind: "noPassword"; dirName: string };   // 通訊錄有帳號但沒有密碼：無法登入

export const normName = (s: string) => s.replace(/\s+/g, "");

export function hisStatus(his: string, dir: DirEntry[]): HisStatus {
  const acc = his.trim();
  if (!acc) return { kind: "empty" };
  const hit = dir.find(d => d.his === acc);
  if (!hit) return { kind: "missing" };
  return hit.hasPw ? { kind: "ok", dirName: hit.name } : { kind: "noPassword", dirName: hit.name };
}

/** HIS 空白的人，依姓名在通訊錄找唯一一筆有帳號的同名者；同名多筆或找不到的列在 unmatched */
export function suggestHis(people: { id: string; name: string; his: string }[], dir: DirEntry[]):
  { fills: { id: string; his: string }[]; unmatched: string[] } {
  const fills: { id: string; his: string }[] = [];
  const unmatched: string[] = [];
  for (const p of people) {
    if (p.his.trim()) continue;
    const hits = [...new Set(dir.filter(d => normName(d.name) === normName(p.name)).map(d => d.his))];
    if (hits.length === 1) fills.push({ id: p.id, his: hits[0] });
    else unmatched.push(p.name);
  }
  return { fills, unmatched };
}
