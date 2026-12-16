/**
 * 自費品項的搜尋與篩選邏輯，桌機 ItemsView 與手機共用（ADR-013）。
 * - 搜尋：空白分隔的多個關鍵字須全部符合；比對品名、院內碼、用途、科別、廠商、單位、備註與所屬套組／醫師
 * - 篩選：科別／用途／品項套組；同區塊「或」、區塊間「且」
 * - 筆數：以「其他區塊條件＋搜尋」計算（facet）
 */

export interface ItemRec {
  hospital_code: string;
  name_zh: string | null;
  name_en: string | null;
  purpose: string | null;
  unit: string | null;
  price: number | null;
  supplier: string | null;
  notes: string | null;
  depts: string[];
}
export type Key = string | number;
export interface SetRec { setId: Key; setName: string; name?: string; doctorName: string; codes: Set<string> }
export type GroupBy = "doctor" | "procedure";

export type Dim = "dept" | "purpose" | "set";
export interface Filters { dept: Set<string>; purpose: Set<string>; set: Set<Key> }
export interface Option<K> { key: K; label: string; sub?: string; count: number }

export const PURPOSE_LIST = [
  "止血劑", "Mesh人工網膜", "骨板", "骨釘", "骨水泥",
  "關節假體", "傷口敷料", "引流耗材", "縫合材料", "內視鏡耗材", "其他",
];
export const DEPT_LIST = ["骨科", "一般外科", "胸腔外科", "泌尿科", "乳房外科", "其他科"];
export const NO_DOCTOR = "未指定醫師";

export const purposeOf = (m: ItemRec) => m.purpose || "其他";

export function emptyFilters(): Filters {
  return { dept: new Set(), purpose: new Set(), set: new Set() };
}

export function filterCount(f: Filters): number {
  return f.dept.size + f.purpose.size + f.set.size;
}

/** 每個品項的搜尋字串（含所屬套組名稱與醫師） */
export function buildHaystacks(items: ItemRec[], sets: SetRec[]): Map<string, string> {
  const setText = new Map<string, string[]>();
  for (const e of sets) for (const c of e.codes) {
    if (!setText.has(c)) setText.set(c, []);
    setText.get(c)!.push(e.setName, e.name ?? "", e.doctorName);
  }
  const map = new Map<string, string>();
  for (const m of items) {
    map.set(m.hospital_code, [
      m.hospital_code, m.name_zh, m.name_en, m.purpose, m.supplier, m.unit, m.notes,
      ...m.depts, ...(setText.get(m.hospital_code) ?? []),
    ].filter(Boolean).join(" ").toLowerCase());
  }
  return map;
}

export function searchItems(items: ItemRec[], haystacks: Map<string, string>, query: string): ItemRec[] {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!terms.length) return items;
  return items.filter(m => {
    const h = haystacks.get(m.hospital_code) ?? "";
    return terms.every(t => h.includes(t));
  });
}

/** 搜尋時只用該套組的名稱、醫師及其品項，避免共用耗材讓其他醫師的套組也命中。 */
export function matchingSets<T extends SetRec>(sets: T[], items: ItemRec[], filters: Filters, query: string): T[] {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  const byItem = filters.dept.size > 0 || filters.purpose.size > 0;
  if (!terms.length && !byItem) {
    return filters.set.size ? sets.filter(set => filters.set.has(set.setId)) : sets;
  }
  const passes = makeMatcher({ sets, filters });
  const matchingItems = items.filter(item => passes(item, "set"));
  const byCode = buildHaystacks(matchingItems, []);
  return sets.filter(set => {
    if (filters.set.size && !filters.set.has(set.setId)) return false;
    const title = [set.name, set.setName, set.doctorName].join(" ").toLowerCase();
    const remaining = terms.filter(term => !title.includes(term));
    if (!byItem && !remaining.length) return true;
    for (const code of set.codes) {
      const text = byCode.get(code);
      if (byItem && text === undefined) continue;
      if (remaining.every(term => (text ?? code.toLowerCase()).includes(term))) return true;
    }
    return false;
  });
}

export interface FilterContext {
  filters: Filters;
  sets: SetRec[];
}

function unionCodes(ids: Set<Key>, lookup: (id: Key) => Set<string> | undefined): Set<string> | null {
  if (!ids.size) return null;
  const out = new Set<string>();
  for (const id of ids) lookup(id)?.forEach(c => out.add(c));
  return out;
}

/** 建立比對函式：passes(item, skip) ＝ 除了 skip 區塊外其他條件都符合 */
export function makeMatcher(ctx: FilterContext) {
  const f = ctx.filters;
  const setById = new Map(ctx.sets.map(e => [e.setId, e]));
  const setCodes = unionCodes(f.set, id => setById.get(id)?.codes);
  return (m: ItemRec, skip?: Dim): boolean => {
    if (skip !== "dept" && f.dept.size && !m.depts.some(d => f.dept.has(d))) return false;
    if (skip !== "purpose" && f.purpose.size && !f.purpose.has(purposeOf(m))) return false;
    if (skip !== "set" && setCodes && !setCodes.has(m.hospital_code)) return false;
    return true;
  };
}

function orderByPreset(keys: string[], preset: string[]) {
  return [...preset.filter(k => keys.includes(k)), ...keys.filter(k => !preset.includes(k)).sort((a, b) => a.localeCompare(b, "zh-TW"))];
}

/** 三個區塊的選項與筆數 */
export function facetOptions(all: ItemRec[], searched: ItemRec[], ctx: FilterContext, groupBy: GroupBy) {
  const passes = makeMatcher(ctx);
  const base = (dim: Dim) => searched.filter(m => passes(m, dim));

  const deptCounts = new Map<string, number>();
  for (const m of base("dept")) for (const d of m.depts) deptCounts.set(d, (deptCounts.get(d) ?? 0) + 1);
  const dept: Option<string>[] = orderByPreset([...new Set(all.flatMap(m => m.depts))], DEPT_LIST)
    .map(d => ({ key: d, label: d, count: deptCounts.get(d) ?? 0 }));

  const purposeCounts = new Map<string, number>();
  for (const m of base("purpose")) purposeCounts.set(purposeOf(m), (purposeCounts.get(purposeOf(m)) ?? 0) + 1);
  const purpose: Option<string>[] = orderByPreset([...new Set(all.map(purposeOf))], PURPOSE_LIST)
    .map(p => ({ key: p, label: p, count: purposeCounts.get(p) ?? 0 }));

  const setBase = new Set(base("set").map(m => m.hospital_code));
  const groups = new Map<string, { title: string; options: Option<Key>[]; codes: Set<string> }>();
  const byDoctor = groupBy === "doctor";
  for (const e of ctx.sets) {
    const title = (byDoctor ? e.doctorName : e.setName).trim();
    const label = byDoctor ? e.setName : e.doctorName;
    const key = title.toLowerCase();
    if (!groups.has(key)) groups.set(key, { title, options: [], codes: new Set() });
    const group = groups.get(key)!;
    const matching = [...e.codes].filter(code => setBase.has(code));
    group.options.push({ key: e.setId, label, count: matching.length });
    matching.forEach(code => group.codes.add(code));
  }
  // 同一院內碼可能出現在數個套組，群組筆數只計一次。
  const setGroups = [...groups.values()].map(({ title, options, codes }) => ({
    title, options, setIds: options.map(o => o.key), count: codes.size,
  })).sort((a, b) => a.title.localeCompare(b.title, "zh-TW"));

  return { dept, purpose, setGroups };
}

export type SetGroup = ReturnType<typeof facetOptions>["setGroups"][number];

/** 群組選取狀態：全部套組已勾／部分已勾／未勾 */
export function groupState(selected: Set<Key>, setIds: Key[]): "all" | "some" | "none" {
  const n = setIds.filter(id => selected.has(id)).length;
  return n === 0 ? "none" : n === setIds.length ? "all" : "some";
}

/** 選取群組內所有套組；已全勾時再按一次則全部取消。回傳新的 Set */
export function toggleGroup(selected: Set<Key>, setIds: Key[]): Set<Key> {
  const next = new Set(selected);
  if (groupState(selected, setIds) === "all") setIds.forEach(id => next.delete(id));
  else setIds.forEach(id => next.add(id));
  return next;
}

/** 結果分段：有勾套組時依「醫師・套組」分段（同一品項可出現在多段），否則單一清單 */
export function sectionize(filtered: ItemRec[], sets: SetRec[], selectedSets: Set<Key>) {
  if (!selectedSets.size) return [{ key: "all", title: null as string | null, items: filtered }];
  return sets
    .filter(e => selectedSets.has(e.setId))
    .map(e => ({ key: `set-${e.setId}`, title: `${e.doctorName}・${e.setName}` as string | null, items: filtered.filter(m => e.codes.has(m.hospital_code)) }))
    .filter(sec => sec.items.length);
}

/** 已選條件標籤；群組內全選時合併成一個 */
export function activeChips(f: Filters, groups: SetGroup[]) {
  const chips: { dim: Dim; key: Key; label: string; type: string; setIds?: Key[] }[] = [];
  for (const d of f.dept) chips.push({ dim: "dept", key: d, label: d, type: "科別" });
  for (const p of f.purpose) chips.push({ dim: "purpose", key: p, label: p, type: "用途" });
  for (const g of groups) {
    const state = groupState(f.set, g.setIds);
    if (state === "all" && g.setIds.length > 1) {
      chips.push({ dim: "set", key: `group:${g.title}`, label: `${g.title}（全部套組）`, type: "套組", setIds: g.setIds });
      continue;
    }
    if (state === "none") continue;
    for (const o of g.options) if (f.set.has(o.key)) chips.push({ dim: "set", key: o.key, label: `${g.title}・${o.label}`, type: "套組" });
  }
  return chips;
}

/** 子字串篩選清單（選項多時的區塊內搜尋）；已勾選的一律保留 */
export function filterOptions<K extends Key>(options: Option<K>[], q: string, selected: Set<K>) {
  const s = q.trim().toLowerCase();
  if (!s) return options;
  return options.filter(o => o.label.toLowerCase().includes(s) || (o.sub ?? "").toLowerCase().includes(s) || selected.has(o.key));
}

export function filterSetGroups(groups: SetGroup[], q: string, selected: Set<Key>) {
  const s = q.trim().toLowerCase();
  if (!s) return groups;
  return groups
    .map(g => ({ ...g, options: g.title.toLowerCase().includes(s) ? g.options : g.options.filter(o => o.label.toLowerCase().includes(s) || selected.has(o.key)) }))
    .filter(g => g.options.length);
}

export function toggleFilter(filters: Filters, dim: Dim, key: Key) {
  const next = new Set<Key>(filters[dim]);
  if (next.has(key)) next.delete(key);
  else next.add(key);
  return { ...filters, [dim]: next };
}

export function removeFilterChip(filters: Filters, chip: { dim: Dim; key: Key; setIds?: Key[] }) {
  if (!chip.setIds) return toggleFilter(filters, chip.dim, chip.key);
  const set = new Set(filters.set);
  for (const id of chip.setIds) set.delete(id);
  return { ...filters, set };
}
