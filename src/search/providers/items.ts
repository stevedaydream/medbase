import { getDb } from "@/db";
import { focusRoute, type SearchProvider } from "../types";

/** 自費品項（可直接複製院內碼） */
export default {
  key: "items",
  tables: ["items"],
  async load() {
    const db = await getDb();
    const rows = await db.select<{ hospital_code: string; name_zh: string | null; name_en: string | null; purpose: string | null; price: number | null; unit: string | null; supplier: string | null; notes: string | null }[]>(
      "SELECT hospital_code, name_zh, name_en, purpose, price, unit, supplier, notes FROM items");
    return rows.map(m => ({
      type: "自費", label: m.name_zh || m.name_en || m.hospital_code,
      sub: [m.hospital_code, m.purpose, m.price ? `$${m.price.toLocaleString()}` : ""].filter(Boolean).join(" · "),
      keywords: [m.name_en, m.supplier].filter(Boolean).join(" "),
      route: focusRoute("/items", "items", m.hospital_code),
      copy: { text: m.hospital_code, label: "複製碼" },
      preview: async () => ({
        fields: [
          { label: "院內碼", value: m.hospital_code, copy: true },
          { label: "中文名", value: m.name_zh ?? "" },
          { label: "英文名", value: m.name_en ?? "", copy: true },
          { label: "用途", value: m.purpose ?? "" },
          { label: "單價", value: m.price ? `$${m.price.toLocaleString()}${m.unit ? ` / ${m.unit}` : ""}` : "" },
          { label: "廠商", value: m.supplier ?? "" },
        ].filter(f => f.value),
        text: m.notes ?? "",
      }),
    }));
  },
} satisfies SearchProvider;
