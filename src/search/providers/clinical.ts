import { getDb } from "@/db";
import { focusRoute, jsonLines, type SearchPreview, type SearchProvider } from "../types";

/** 套組管理：處方、手術處置、疾病常規、檢查處置；預覽直接顯示醫囑（每行可點擊複製） */
type Row = { id: number; name: string; a: string | null; b: string | null; c: string | null };
type Full = Record<string, string | null>;
const lines = (v: string | null) => (v ?? "").split(/\r?\n/).filter(s => s.trim());

const SOURCES: { table: string; tab: string; type: string; sql: string; preview: (r: Full) => SearchPreview }[] = [
  {
    table: "prescriptions", tab: "prescriptions", type: "處方",
    sql: "SELECT id, name, category AS a, NULL AS b, indication AS c FROM prescriptions",
    preview: r => ({
      fields: [{ label: "分類", value: r.category ?? "" }, { label: "適應症", value: r.indication ?? "" }].filter(f => f.value),
      sections: [{ title: "醫囑", lines: jsonLines(r.orders) }], text: r.notes ?? "",
    }),
  },
  {
    table: "surgery", tab: "surgery", type: "手術",
    sql: "SELECT id, name, category AS a, NULL AS b, indication AS c FROM surgery",
    preview: r => ({
      fields: [{ label: "科別", value: r.category ?? "" }, { label: "適應症", value: r.indication ?? "" }].filter(f => f.value),
      sections: [{ title: "術前醫囑", lines: jsonLines(r.pre_op_orders) }, { title: "術後醫囑", lines: jsonLines(r.post_op_orders) }],
      text: r.notes ?? "",
    }),
  },
  {
    table: "disease", tab: "disease", type: "疾病",
    sql: "SELECT id, name, icd10 AS a, category AS b, NULL AS c FROM disease",
    preview: r => ({
      fields: [{ label: "ICD-10", value: r.icd10 ?? "", copy: true }, { label: "科別", value: r.category ?? "" }].filter(f => f.value),
      sections: [
        { title: "入院檢查", lines: jsonLines(r.workup) },
        { title: "常規醫囑", lines: jsonLines(r.treatment_orders) },
        { title: "會診流程", lines: lines(r.consult_flow) },
      ],
      text: r.notes ?? "",
    }),
  },
  {
    table: "examination", tab: "examination", type: "檢查",
    sql: "SELECT id, name, his_code AS a, category AS b, indication AS c FROM examination",
    preview: r => ({
      fields: [
        { label: "HIS 代碼", value: r.his_code ?? "", copy: true },
        { label: "分類", value: r.category ?? "" },
        { label: "適應症", value: r.indication ?? "" },
      ].filter(f => f.value),
      sections: [{ title: "開單注意", lines: jsonLines(r.orders) }], text: r.notes ?? "",
    }),
  },
];

export default {
  key: "clinical",
  tables: SOURCES.map(s => s.table),
  async load() {
    const db = await getDb();
    const parts = await Promise.all(SOURCES.map(async s => (await db.select<Row[]>(s.sql)).map(r => ({
      type: s.type, label: r.name, sub: [r.a, r.b].filter(Boolean).join(" · "), keywords: r.c ?? "",
      route: focusRoute("/sets", s.table, r.id, { tab: s.tab }),
      preview: async () => {
        const [full] = await db.select<Full[]>(`SELECT * FROM ${s.table} WHERE id = ?`, [r.id]);
        return full ? s.preview(full) : {};
      },
    }))));
    return parts.flat();
  },
} satisfies SearchProvider;
