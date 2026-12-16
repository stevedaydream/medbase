<script setup lang="ts">
import { useRoute, useRouter } from "vue-router";
import SetsView, { type SetRow } from "./SetsView.vue";
import ItemFilters from "@/shared/ItemFilters.vue";
import UiIcon from "@/shared/UiIcon.vue";
import HospitalCode from "@/components/HospitalCode.vue";
import TipBar from "@/tips/TipBar.vue";
import { ref, computed, onMounted, watch } from "vue";
import { useFocusFromRoute } from "@/composables/useFocusFromRoute";
import { refDebounced } from "@vueuse/core";
import { getDb } from "@/db";
import { onTableSynced } from "@/composables/useTableSync";
import CloudSyncButtons from "@/components/CloudSyncButtons.vue";
import {
  NO_DOCTOR, buildHaystacks, searchItems, makeMatcher, matchingSets, facetOptions, sectionize,
  activeChips as chipsOf, emptyFilters, filterCount, removeFilterChip,
  type Dim, type Key, type GroupBy, type FilterContext,
} from "@/shared/itemsSearch";

/**
 * 自費品項查詢。
 * 左側篩選欄：科別／用途／品項套組三個區塊，同區塊內勾選為「或」、區塊之間為「且」；
 * 每個選項的筆數以「其他區塊條件＋搜尋」計算，勾下去前就知道會剩幾筆。
 * 搜尋：空白分隔的多個關鍵字須全部符合，比對品名、院內碼、用途、科別、廠商、單位、備註，以及含此品項的套組名稱與醫師。
 * 結果：兩行式清單，窄寬度也能看到所有欄位。
 */

interface Item {
  hospital_code: string;
  name_en: string | null;
  name_zh: string | null;
  purpose: string | null;
  unit: string | null;
  price: number | null;
  supplier: string | null;
  notes: string | null;
  depts: string[];
}
interface SetEntry extends SetRow { setId: number; setName: string; doctorName: string; codes: Set<string> }


const route = useRoute();
const router = useRouter();
const showSets = computed(() => route.query.tab === "sets");
const setsPanel = ref<InstanceType<typeof SetsView>>();
const selectedId = ref<number | null>(null);

function selectTab(sets: boolean) {
  router.replace({ query: { ...route.query, tab: sets ? "sets" : undefined, focus: undefined } });
}

const items     = ref<Item[]>([]);
const searchRaw = ref("");
const search    = refDebounced(searchRaw, 200);
const loading   = ref(true);
const errMsg    = ref("");
// ── 篩選狀態 ─────────────────────────────────────────────────────
const filters = ref(emptyFilters());
const groupBy = ref<GroupBy>("procedure");
const filterPanel = ref<InstanceType<typeof ItemFilters>>();
const setEntries = ref<SetEntry[]>([]);


onMounted(async () => {
  try {
    await loadItems();
    await loadSets();
  } catch (e) { errMsg.value = `載入失敗：${(e as Error).message}`; }
  finally { loading.value = false; }
});

async function loadItems() {
  const db = await getDb();
  const raw = await db.select<Omit<Item, "depts">[]>("SELECT * FROM items ORDER BY name_zh");
  const deptRows = await db.select<{ hospital_code: string; dept: string }[]>(
    "SELECT hospital_code, dept FROM item_depts"
  );
  const deptMap = new Map<string, string[]>();
  for (const r of deptRows) {
    if (!deptMap.has(r.hospital_code)) deptMap.set(r.hospital_code, []);
    deptMap.get(r.hospital_code)!.push(r.dept);
  }
  items.value = raw.map(it => ({ ...it, depts: deptMap.get(it.hospital_code) ?? [] }));
}

async function loadSets() {
  try {
    const db = await getDb();
    const rows = await db.select<(SetRow & { hospital_code: string | null })[]>(`
      SELECT s.*, p.name AS phys_name, si.hospital_code
      FROM sets s
      LEFT JOIN set_items si ON s.id = si.set_id
      LEFT JOIN physicians p ON p.id = s.physician_id
    `);
    const map = new Map<number, SetEntry>();
    for (const row of rows) {
      if (!map.has(row.id)) {
        map.set(row.id, {
          ...row, setId: row.id, setName: row.surgery_type?.trim() || row.name,
          doctorName: row.phys_name || NO_DOCTOR, codes: new Set(),
        });
      }
      if (row.hospital_code) map.get(row.id)!.codes.add(row.hospital_code);
    }
    setEntries.value = [...map.values()].sort((a, b) =>
      a.doctorName.localeCompare(b.doctorName, "zh-TW") || a.setName.localeCompare(b.setName, "zh-TW"));
    // 已不存在的套組從篩選中移除
    const alive = new Set<Key>(setEntries.value.map(e => e.setId));
    if ([...filters.value.set].some(id => !alive.has(id)))
      filters.value.set = new Set([...filters.value.set].filter(id => alive.has(id)));
  } catch { showSyncToast("品項套組載入失敗，請重新開啟自費品項"); }
}

// ── 比對（邏輯見 shared/itemsSearch，手機共用）──────────────────
const haystacks = computed(() => buildHaystacks(items.value, setEntries.value));
const searched = computed(() => searchItems(items.value, haystacks.value, search.value));

const ctx = computed<FilterContext>(() => ({
  filters: filters.value,
  sets: setEntries.value,
}));

const visibleSets = computed(() => matchingSets(setEntries.value, items.value, filters.value, search.value));
const setGroups = computed(() => {
  const visible = new Map<Key, SetEntry>(visibleSets.value.map(entry => [entry.id, entry]));
  return facets.value.setGroups.map(group => ({
    title: group.title,
    entries: group.setIds.map(id => visible.get(id)).filter((entry): entry is SetEntry => !!entry),
  })).filter(group => group.entries.length);
});

const activeSet = computed(() => {
  const focus = route.query.focus;
  if (typeof focus === "string" && focus.startsWith("sets:")) {
    return setEntries.value.find(s => String(s.id) === focus.slice(5)) ?? null;
  }
  return visibleSets.value.find(s => s.id === selectedId.value) ?? setGroups.value[0]?.entries[0] ?? null;
});

function focusSet(id: number) {
  clearAll();
  panelOpen.value = true;
  sectionOpen.value.set = true;
  selectedId.value = id;
}

useFocusFromRoute("sets", () => setEntries.value, s => s.id, s => focusSet(s.id));

const priceOrder = ref<"default" | "asc" | "desc">("default");
const results = ref<HTMLElement>();
const filtered = computed(() => {
  const passes = makeMatcher(ctx.value);
  const matches = searched.value.filter(m => passes(m));
  if (priceOrder.value === "default") return matches;
  const direction = priceOrder.value === "asc" ? 1 : -1;
  return matches.sort((a, b) => {
    if (a.price == null || b.price == null) return Number(a.price == null) - Number(b.price == null);
    return direction * (a.price - b.price);
  });
});

/** 結果分段：有勾套組時依「醫師・套組」分段，同一品項屬於多個已勾套組會在各段出現 */
watch([search, filters, priceOrder], () => results.value?.scrollTo(0, 0));
const sections = computed(() => sectionize(filtered.value, setEntries.value, filters.value.set));

// ── 各區塊選項與筆數 ─────────────────────────────────────────────
const facets = computed(() => facetOptions(items.value, searched.value, ctx.value, groupBy.value));
const selectedCount = computed(() => filterCount(filters.value));
const activeChips = computed(() => chipsOf(filters.value, facets.value.setGroups));

function resetAllFilters() {
  filters.value = emptyFilters();
  filterPanel.value?.resetQueries();
}

// 全域搜尋點結果：?focus=items:<院內碼>，清掉篩選並以院內碼搜尋
useFocusFromRoute("items", () => items.value, m => m.hospital_code, m => { resetAllFilters(); searchRaw.value = m.hospital_code; });

function clearAll() {
  searchRaw.value = "";
  resetAllFilters();
}

// ── 篩選欄：收合狀態（記在本機）────────────────────────────────
const PANEL_KEY = "items-filter-panel";
const panelOpen = ref(true);
const sectionOpen = ref<Record<Dim, boolean>>({ dept: !showSets.value, purpose: !showSets.value, set: showSets.value });
try {
  const saved = JSON.parse(localStorage.getItem(PANEL_KEY) ?? "null");
  if (saved) {
    panelOpen.value = showSets.value || (saved.panelOpen ?? true);
    const previous = saved.sectionOpen;
    sectionOpen.value = {
      dept: previous?.dept ?? true,
      purpose: previous?.purpose ?? true,
      set: showSets.value || previous?.set || previous?.surgery || false,
    };
    if (saved.groupBy === "doctor") groupBy.value = "doctor";
  }
} catch { /* 無法讀取時用預設 */ }
watch(showSets, visible => {
  if (visible) {
    panelOpen.value = true;
    sectionOpen.value.set = true;
  }
});
watch([showSets, panelOpen, () => sectionOpen.value.set, groupBy, () => activeSet.value?.id], () => {
  if (showSets.value && panelOpen.value && sectionOpen.value.set) {
    document.querySelector('[data-set-list] [aria-current="true"]')?.scrollIntoView({ block: "nearest" });
  }
}, { flush: "post" });
watch([panelOpen, sectionOpen, groupBy], () => {
  try { localStorage.setItem(PANEL_KEY, JSON.stringify({ panelOpen: panelOpen.value, sectionOpen: sectionOpen.value, groupBy: groupBy.value })); } catch { /* 忽略 */ }
}, { deep: true });

// ── 雲端同步 ─────────────────────────────────────────────────────
const syncToast = ref("");
let syncToastTimer: ReturnType<typeof setTimeout> | null = null;
function showSyncToast(msg: string) {
  syncToast.value = msg;
  if (syncToastTimer) clearTimeout(syncToastTimer);
  syncToastTimer = setTimeout(() => { syncToast.value = ""; }, 3000);
}
onTableSynced("items", loadItems);
onTableSynced("sets", loadSets);
onTableSynced("physicians", loadSets);
</script>

<template>
  <div class="flex flex-col h-full gap-3 text-fg">
    <div role="tablist" aria-label="自費品項" class="flex gap-5 border-b border-hairline">
      <button v-for="tab in [{ sets: false, title: '全部品項' }, { sets: true, title: '品項套組' }]"
        :key="tab.title" role="tab" :aria-selected="showSets === tab.sets" @click="selectTab(tab.sets)"
        class="px-1 pb-3 border-b-3 font-bold cursor-pointer"
        :class="showSets === tab.sets ? 'border-accent text-accent' : 'border-transparent text-muted hover:text-fg'">
        {{ tab.title }}
      </button>
    </div>
    <div class="flex flex-1 min-h-0 gap-3">
      <!-- ── 左側篩選欄 ──────────────────────────────────────── -->
      <aside v-show="panelOpen" aria-label="篩選條件"
        class="w-[clamp(12rem,20vw,16rem)] shrink-0 flex flex-col bg-elevated border border-hairline rounded-xl overflow-hidden">
        <div class="flex items-center gap-2 px-3 py-3 border-b border-hairline">
          <UiIcon name="settings" class="text-accent" />
          <h2 class="font-bold text-sm">篩選條件</h2>
          <button @click="panelOpen = false" title="收起篩選欄" aria-label="收起篩選欄"
            class="ml-auto size-7 rounded-md text-muted hover:bg-raised cursor-pointer">‹</button>
        </div>
        <ItemFilters ref="filterPanel" v-model="filters" v-model:open="sectionOpen" v-model:group-by="groupBy"
          :facets="facets" :visible-set-count="showSets ? visibleSets.length : undefined" :loading="loading" class="flex-1 overflow-y-auto custom-scrollbar">
          <template v-if="showSets" #setList>
            <div data-set-list>
              <p v-if="!setGroups.length" class="p-2 text-sm text-muted">{{ loading ? "載入中…" : "沒有符合條件的套組" }}</p>
              <div v-for="group in setGroups" :key="group.title" class="mb-2">
                <h3 class="px-2 py-1 text-sm font-bold break-words">{{ group.title }}</h3>
                <button v-for="s in group.entries" :key="s.id" :data-focus-id="`sets:${s.id}`"
                  :aria-current="activeSet?.id === s.id" @click="selectedId = s.id"
                  class="w-full flex items-center gap-2 rounded-lg px-2 py-2 text-left text-sm cursor-pointer scroll-mt-14"
                  :class="activeSet?.id === s.id ? 'bg-accent/10 text-accent font-semibold shadow-[inset_3px_0_var(--color-accent)]' : 'hover:bg-surface text-fg-secondary'">
                  <span class="min-w-0 flex-1 break-words">
                    {{ groupBy === 'doctor' ? s.setName : s.doctorName }}
                    <span v-if="s.name !== s.setName" class="block text-xs text-muted font-normal">{{ s.name }}</span>
                  </span>
                  <span class="text-xs tabular-nums text-muted">{{ s.codes.size }} 項</span>
                </button>
              </div>
            </div>
          </template>
        </ItemFilters>
        <div v-if="selectedCount"
          class="flex items-center justify-between border-t border-hairline bg-surface px-3 py-2 text-xs">
          <span>已選 {{ selectedCount }} 項</span>
          <button @click="resetAllFilters" class="cursor-pointer font-semibold text-accent py-1 hover:underline">重設篩選</button>
        </div>
      </aside>

      <!-- ── 右側：搜尋與結果 ────────────────────────────────── -->
      <div class="flex-1 min-w-0 flex flex-col gap-3">
        <TipBar :ids="['items-filter', 'app-search']" class="shrink-0" />
        <div class="shrink-0 flex flex-col gap-2 bg-elevated border border-hairline rounded-xl px-3 py-3">
          <div class="flex items-center gap-3 flex-wrap">
            <button v-if="!panelOpen" @click="panelOpen = true"
              class="shrink-0 px-2.5 py-1.5 rounded-xl bg-sunken border border-hairline text-xs font-bold text-fg-secondary hover:text-fg cursor-pointer">
              ⟩ 篩選<span v-if="selectedCount" class="ml-1 text-accent">{{ selectedCount }}</span>
            </button>
            <div class="relative flex-1 min-w-[12rem]">
              <UiIcon name="search" class="absolute left-3 top-2.5 text-muted pointer-events-none" />
              <input v-model="searchRaw" @keydown.esc="searchRaw = ''"
                aria-label="搜尋自費品項" placeholder="搜尋品名、院內碼、用途、醫師或套組…"
                title="可搜尋品名、院內碼、用途、科別、廠商、醫師、套組，空白分隔多個關鍵字"
                class="w-full pl-10 pr-8 h-10 rounded-lg bg-surface border border-hairline text-fg text-sm placeholder-muted outline-none focus:border-accent/50" />
              <button v-if="searchRaw" @click="searchRaw = ''"
                class="absolute right-2.5 top-1.5 text-muted hover:text-fg-secondary text-lg leading-none cursor-pointer" title="清除">×</button>
            </div>
            <select v-show="!showSets" v-model="priceOrder" aria-label="品項排序" class="h-10 px-2 rounded-lg text-sm bg-elevated border border-hairline cursor-pointer">
              <option value="default">預設排序</option>
              <option value="asc">單價低到高</option>
              <option value="desc">單價高到低</option>
            </select>
            <button v-if="showSets" @click="setsPanel?.openAddSet()" class="px-3 h-10 rounded-lg bg-accent text-white font-semibold text-sm cursor-pointer">＋新增套組</button>
            <CloudSyncButtons v-show="showSets" table="sets" @synced="loadSets" @message="showSyncToast" />
            <CloudSyncButtons v-show="!showSets" table="items" class="shrink-0" @synced="loadItems" @message="showSyncToast" />
          </div>

          <div v-if="activeChips.length" class="flex flex-wrap items-center gap-1.5">
            <span v-for="c in activeChips" :key="`${c.dim}-${c.key}`"
              class="inline-flex items-center gap-1 pl-2 pr-1 py-0.5 rounded-full text-xs bg-accent/10 text-accent">
              <span class="text-2xs opacity-70">{{ c.type }}</span>
              {{ c.label }}
              <button @click="filters = removeFilterChip(filters, c)" class="px-1 opacity-60 hover:opacity-100 cursor-pointer" :title="`移除 ${c.label}`">×</button>
            </span>
            <button @click="resetAllFilters" class="text-xs text-muted hover:text-accent cursor-pointer ml-1">清除全部</button>
          </div>
        </div>

        <div v-show="showSets" class="flex-1 min-h-0 flex flex-col">
          <SetsView ref="setsPanel" :visible="showSets" :all-sets="setEntries" :active-set="activeSet"
            :all-items="items" :reload-sets="loadSets" :reload-items="loadItems"
            @created="focusSet" @clear="clearAll" />
        </div>
        <!-- 結果清單 -->
        <div v-show="!showSets" class="min-h-0 flex-1 flex flex-col bg-elevated border border-hairline rounded-xl overflow-hidden">
          <div class="flex items-center justify-between px-4 py-2.5 border-b border-hairline text-sm">
            <span aria-live="polite"><strong class="text-accent">{{ filtered.length }}</strong> / {{ items.length }} 筆</span>
            <span class="text-muted text-xs">點院內碼複製</span>
          </div>
          <div ref="results" class="item-results flex-1 min-h-0 overflow-y-auto custom-scrollbar">
            <p v-if="errMsg" class="py-16 text-center text-danger text-sm font-bold">{{ errMsg }}</p>
            <p v-else-if="loading" class="py-16 text-center text-muted text-sm">載入中…</p>
            <div v-else-if="!filtered.length" class="py-16 text-center text-sm text-muted space-y-2">
              <p>找不到符合條件的品項</p>
              <button v-if="searchRaw || activeChips.length" @click="clearAll"
                class="text-xs text-accent hover:underline cursor-pointer">清除搜尋與篩選</button>
            </div>

            <template v-else>
              <section v-for="sec in sections" :key="sec.key">
                <h3 v-if="sec.title" class="sticky top-0 z-10 px-4 py-2 border-b border-hairline bg-surface text-base font-bold">
                  {{ sec.title }} <span class="text-xs font-normal text-muted">{{ sec.items.length }} 筆</span>
                </h3>
                <div v-for="m in sec.items" :key="m.hospital_code"
                  class="item-row px-4 py-3 border-b border-hairline last:border-0 hover:bg-accent/5 focus-within:bg-accent/5">
                  <!-- 院內碼與「加入套組」上下分開，避免要複製時誤按 -->
                  <div class="flex flex-col items-start gap-3">
                    <HospitalCode :code="m.hospital_code" class="break-all text-base!" @message="showSyncToast" />
                    <button class="text-xs font-semibold text-accent cursor-pointer hover:underline" @click="setsPanel?.quickAdd(m)">＋加入套組</button>
                  </div>
                  <div class="item-name min-w-0 break-words">
                    <p class="font-semibold">{{ m.name_zh || m.name_en || '—' }}</p>
                    <p v-if="m.name_zh && m.name_en" class="text-sm text-muted">{{ m.name_en }}</p>
                    <div class="flex flex-wrap gap-1.5 mt-1 text-xs">
                      <span v-if="m.purpose" class="rounded-md bg-accent/10 text-accent px-2 py-0.5">{{ m.purpose }}</span>
                      <span v-for="d in m.depts" :key="d" class="rounded-md bg-sunken text-fg-secondary px-2 py-0.5">{{ d }}</span>
                    </div>
                    <p v-if="m.supplier || m.notes" class="mt-1 text-xs leading-relaxed text-muted">{{ [m.supplier, m.notes].filter(Boolean).join(' · ') }}</p>
                  </div>
                  <div class="item-price text-right">
                    <strong class="tabular-nums">{{ m.price != null ? '$' + m.price.toLocaleString() : '未定價' }}</strong>
                    <p v-if="m.unit" class="text-xs text-muted">單位 {{ m.unit }}</p>
                  </div>
                </div>
              </section>
            </template>
          </div>
        </div>
      </div>

    </div>

    <!-- Toast -->
    <Transition name="toast">
      <div v-if="syncToast" role="status"
        class="fixed bottom-6 left-1/2 -translate-x-1/2 px-5 py-2.5 bg-surface/90 border border-hairline text-fg text-xs font-bold rounded-2xl shadow-2xl z-50 pointer-events-none backdrop-blur-md">
        {{ syncToast }}
      </div>
    </Transition>
  </div>

</template>

<style scoped>
.toast-enter-active, .toast-leave-active { transition: opacity .25s, transform .25s; }
.toast-enter-from, .toast-leave-to { opacity: 0; transform: translateX(-50%) translateY(8px); }

/* Custom scrollbar */
.custom-scrollbar::-webkit-scrollbar {
  width: 4px;
  height: 4px;
}
.custom-scrollbar::-webkit-scrollbar-track {
  background: transparent;
}
.custom-scrollbar::-webkit-scrollbar-thumb {
  background: var(--color-raised);
  border-radius: 2px;
}
.custom-scrollbar::-webkit-scrollbar-thumb:hover {
  background: var(--color-muted);
}
.item-results { container-type: inline-size; }
.item-row {
  display: grid;
  grid-template-columns: 7rem minmax(0, 1fr) minmax(6rem, max-content);
  align-items: baseline;
  gap: .35rem 1rem;
}
.item-price { max-width: 10rem; overflow-wrap: anywhere; }
@container (width < 32rem) {
  .item-row { grid-template-columns: minmax(0, 1fr) auto; }
  .item-name { grid-row: 2; grid-column: 1 / -1; }
}
</style>
