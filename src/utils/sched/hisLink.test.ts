import { describe, it, expect } from "vitest";
import { hisStatus, suggestHis, type DirEntry } from "./hisLink";

const dir: DirEntry[] = [
  { name: "王 小明", his: "1001", hasPw: true },
  { name: "李小華", his: "1002", hasPw: false },
  { name: "陳同名", his: "2001", hasPw: true },
  { name: "陳同名", his: "2002", hasPw: true },
];

describe("hisLink", () => {
  it("帳號狀態：空白、通訊錄沒有、沒有密碼、正常", () => {
    expect(hisStatus(" ", dir)).toEqual({ kind: "empty" });
    expect(hisStatus("9999", dir)).toEqual({ kind: "missing" });
    expect(hisStatus("1002", dir)).toEqual({ kind: "noPassword", dirName: "李小華" });
    expect(hisStatus(" 1001 ", dir)).toEqual({ kind: "ok", dirName: "王 小明" });
  });

  it("依姓名補 HIS：只補空白、忽略空白字元、同名多筆不補", () => {
    const r = suggestHis([
      { id: "a", name: "王小明", his: "" },
      { id: "b", name: "李小華", his: "1002" },
      { id: "c", name: "陳同名", his: "" },
      { id: "d", name: "沒這人", his: "" },
    ], dir);
    expect(r.fills).toEqual([{ id: "a", his: "1001" }]);
    expect(r.unmatched).toEqual(["陳同名", "沒這人"]);
  });
});
