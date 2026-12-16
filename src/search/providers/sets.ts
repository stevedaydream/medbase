import { getDb } from "@/db";
import { focusRoute, type SearchProvider } from "../types";

/** 品項套組；預覽列出套組內的品項與院內碼 */
export default {
  key: "sets",
  tables: ["sets"],
  async load() {
    const db = await getDb();
    const rows = await db.select<{ id: number; name: string; surgery_type: string | null; doctor: string; notes: string | null }[]>(
      "SELECT s.id, s.name, s.surgery_type, COALESCE(p.name, '') AS doctor, s.notes FROM sets s LEFT JOIN physicians p ON s.physician_id = p.id");
    return rows.map(r => ({
      type: "套組", label: r.name, sub: [r.surgery_type, r.doctor].filter(Boolean).join(" · "),
      route: focusRoute("/items", "sets", r.id, { tab: "sets" }),
      preview: async () => {
        const items = await db.select<{ hospital_code: string; name: string | null; quantity: number | null; is_optional: number | null }[]>(
          `SELECT si.hospital_code, COALESCE(i.name_zh, i.name_en) AS name, si.quantity, si.is_optional
             FROM set_items si LEFT JOIN items i ON i.hospital_code = si.hospital_code
            WHERE si.set_id = ? ORDER BY si.sort_order, si.id`, [r.id]);
        return {
          fields: [
            { label: "術式", value: r.surgery_type ?? "" },
            { label: "醫師", value: r.doctor },
          ].filter(f => f.value),
          sections: [
            { title: `品項（${items.length}）`, lines: items.map(i => `${i.hospital_code}  ${i.name ?? ""} ×${i.quantity ?? 1}${i.is_optional ? "（選用）" : ""}`) },
            { title: "院內碼", lines: items.map(i => i.hospital_code) },
          ],
          text: r.notes ?? "",
        };
      },
    }));
  },
} satisfies SearchProvider;
