import { loadSdm } from "@/composables/useSdm";
import type { SdmField } from "@/shared/sdm/types";
import { focusRoute, type SearchPreview, type SearchProvider } from "../types";

type Field = NonNullable<SearchPreview["fields"]>[number];

/** 預覽欄位：空的略過；每欄只顯示第一行，複製時是完整內容（對照 HIS 表單逐欄貼上） */
function field(label: string, value: string | undefined): Field[] {
  const v = (value ?? "").trim();
  return v ? [{ label, value: v, copy: true, clamp: true }] : [];
}
const extras = (xs: SdmField[], prefix = "") => xs.flatMap(f => field(prefix + f.label, f.value));

/** SDM 範本（ADR-021） */
export default {
  key: "sdm",
  tables: ["sdm_templates"],
  async load() {
    return (await loadSdm()).map(e => ({
      type: "SDM", label: e.name, sub: [e.spec.dept, e.spec.purposeNote].filter(Boolean).join(" · "),
      keywords: [...e.spec.keywords, ...e.spec.decisions.flatMap(d => [d.name, d.surgeryName, d.examName])].join(" "),
      route: focusRoute("/sets", "sdm", e.uid, { tab: "sdm" }),
      preview: async (): Promise<SearchPreview> => {
        const s = e.spec;
        const multi = s.decisions.length > 1;
        return {
          fields: [
            ...field("主要目的", s.purpose),
            ...field("目的說明", s.purposeNote),
            ...field("治療溝通及說明", s.explanation),
            ...field("進行方式", [...s.methods, s.methodsOther].filter(Boolean).join("、")),
            ...extras(s.extra),
            ...s.decisions.flatMap(d => {
              const p = multi && d.name ? `${d.name}・` : "";
              return [
                ...field(`${p}確認照護方向`, d.careDirection),
                ...field(`${p}其它`, d.other),
                ...field(`${p}病家意向`, d.intent === "其他" ? d.intentOther || "其他" : d.intent),
                ...field(`${p}手術`, [d.surgery, d.surgeryName].filter(Boolean).join("：")),
                ...field(`${p}檢查`, [d.exam, d.examName].filter(Boolean).join("：")),
                ...field(`${p}氣切`, d.trach),
                ...field(`${p}插管`, d.intubation),
                ...extras(d.extra, p),
              ];
            }),
          ],
        };
      },
    }));
  },
} satisfies SearchProvider;
