<script setup lang="ts">
import ItemFilters from '@shared/ItemFilters.vue'
import { ref, computed, watch } from 'vue'
import { can } from '../lib/access'
import { onBeforeRouteLeave, useRoute, useRouter } from 'vue-router'
import PageHeader from '../components/PageHeader.vue'
import BottomSearch from '../components/BottomSearch.vue'
import SideDrawer from '../components/SideDrawer.vue'
import { items, setRecs } from '../lib/records'
import { copy } from '../lib/ui'
import {
  buildHaystacks, searchItems, makeMatcher, matchingSets, facetOptions, sectionize, activeChips, emptyFilters, removeFilterChip,
  filterCount, type Dim, type GroupBy, type FilterContext,
} from '@shared/itemsSearch'
import { pullRefresh } from '../lib/data'
import { usePullRefresh } from '../lib/pull'

/** 自費品項（篩選與搜尋邏輯與桌機共用 shared/itemsSearch） */
const route = useRoute()
const router = useRouter()
const showSets = computed(() => can('sets') && route.query.tab === 'sets')
const scrollTop = { items: 0, sets: 0 }
async function selectTab(sets: boolean) {
  if (sets === showSets.value) return
  scrollTop[showSets.value ? 'sets' : 'items'] = window.scrollY
  await router.replace({ query: { ...route.query, tab: sets ? 'sets' : undefined } })
  window.scrollTo(0, scrollTop[sets ? 'sets' : 'items'])
}

const q = ref(typeof route.query.q === 'string' ? route.query.q : '')
const drawer = ref(false)

const filters = ref(emptyFilters())
const groupBy = ref<GroupBy>('procedure')
const filterPanel = ref<InstanceType<typeof ItemFilters>>()
const ctx = computed<FilterContext>(() => ({ filters: filters.value, sets: setRecs.value }))
watch(setRecs, sets => {
  const ids = new Set(sets.map(s => s.setId))
  filters.value.set = new Set([...filters.value.set].filter(id => ids.has(id)))
})

const haystacks = computed(() => buildHaystacks(items.value, setRecs.value))
const searched = computed(() => searchItems(items.value, haystacks.value, q.value))
const filtered = computed(() => { const passes = makeMatcher(ctx.value); return searched.value.filter(m => passes(m)) })
const matching = computed(() => matchingSets(setRecs.value, items.value, filters.value, q.value))
const sections = computed(() => sectionize(filtered.value, setRecs.value, filters.value.set))
const facets = computed(() => facetOptions(items.value, searched.value, ctx.value, groupBy.value))
const chips = computed(() => activeChips(filters.value, facets.value.setGroups))
const nFilters = computed(() => filterCount(filters.value))

const open = ref<Record<Dim, boolean>>({ dept: true, purpose: false, set: false })
// 返回套組清單時恢復這一筆歷史紀錄的查詢，不影響從其他入口新開的頁面。
const saved = window.history.state?.itemsView
if (saved && showSets.value) {
  q.value = saved.query
  groupBy.value = saved.groupBy
  filters.value = { dept: new Set(saved.dept), purpose: new Set(saved.purpose), set: new Set(saved.set) }
}
onBeforeRouteLeave(to => {
  if (!to.path.startsWith('/sets/sets/')) return
  const { dept, purpose, set } = filters.value
  const itemsView = { query: q.value, groupBy: groupBy.value, dept: [...dept], purpose: [...purpose], set: [...set] }
  window.history.replaceState({ ...window.history.state, itemsView }, '')
})

function reset() {
  filters.value = emptyFilters()
  filterPanel.value?.resetQueries()
}

usePullRefresh(() => pullRefresh(['items', 'sets']))
</script>

<template>
  <div class="accent-indigo pad-search min-w-0 wrap-anywhere">
    <PageHeader title="自費品項" back>
      <template #right>
        <span class="shrink-0 text-xs text-muted tabular-nums">{{ showSets ? matching.length + ' 組' : filtered.length + '/' + items.length }}</span>
      </template>
      <div v-if="can('sets')" role="tablist" aria-label="自費品項" class="flex px-4 gap-5">
        <button v-for="tab in [{ sets: false, title: '全部品項' }, { sets: true, title: '品項套組' }]" :key="tab.title"
          role="tab" :aria-selected="showSets === tab.sets" @click="selectTab(tab.sets)"
          class="h-11 border-b-2 font-semibold" :class="showSets === tab.sets ? 'border-accent text-accent' : 'border-transparent text-muted'">{{ tab.title }}</button>
      </div>
      <div v-if="chips.length" class="flex gap-1.5 px-4 pb-2 overflow-x-auto no-scrollbar">
        <span v-for="c in chips" :key="`${c.dim}-${c.key}`" class="shrink-0 inline-flex items-center gap-1 h-8 pl-3 pr-1 rounded-full bg-accent/10 text-accent text-sm">
          <span class="text-2xs opacity-70">{{ c.type }}</span>{{ c.label }}
          <button @click="filters = removeFilterChip(filters, c)" class="w-6 h-6 text-base" :aria-label="`移除 ${c.label}`">×</button>
        </span>
        <button @click="reset" class="shrink-0 h-8 px-3 text-sm text-muted">清除</button>
      </div>
    </PageHeader>

    <div v-if="showSets" class="p-4">
      <p v-if="!matching.length" class="cat-empty py-12 text-center text-sm text-muted">找不到符合條件的套組</p>
      <div v-else class="rounded-xl bg-elevated border border-hairline divide-y divide-hairline">
        <RouterLink v-for="s in matching" :key="s.setId" :to="`/sets/sets/${s.setId}`" class="flex items-center gap-3 p-3">
          <div class="flex-1 min-w-0">
            <p class="font-semibold">{{ s.name || s.setName }}</p>
            <p class="text-sm text-muted">{{ s.doctorName }} {{ s.name !== s.setName ? ' · ' + s.setName : '' }}</p>
          </div>
          <span class="shrink-0 text-sm text-muted">{{ s.codes.size }} 項 ›</span>
        </RouterLink>
      </div>
    </div>
    <div v-else class="py-2">
      <p v-if="!items.length" class="cat-empty py-12 text-center text-sm text-muted">尚無資料</p>
      <p v-else-if="!filtered.length" class="cat-empty py-12 text-center text-sm text-muted">找不到符合條件的品項</p>
      <section v-for="sec in sections" :key="sec.key">
        <h2 v-if="sec.title" class="section-anchor sticky top-[5.75rem] z-10 px-4 py-2 bg-sunken border-y border-hairline text-lg font-bold text-fg">
          {{ sec.title }} <span class="text-xs font-normal text-muted">{{ sec.items.length }} 筆</span>
        </h2>
        <div v-for="m in sec.items" :key="m.hospital_code" class="px-4 py-2.5 border-b border-hairline bg-surface">
          <div class="grid grid-cols-[fit-content(35%)_minmax(0,1fr)_fit-content(35%)] items-baseline gap-2">
            <button @click="copy(m.hospital_code, '院內碼')" class="text-left font-mono text-sm font-bold text-accent">{{ m.hospital_code }}</button>
            <span class="min-w-0 font-bold text-fg">{{ m.name_zh || m.name_en || '—' }}</span>
            <span class="text-right font-mono font-bold text-success tabular-nums">{{ m.price != null ? `$${m.price.toLocaleString()}` : '—' }}</span>
          </div>
          <div class="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-fg-secondary">
            <span v-if="m.name_zh && m.name_en">{{ m.name_en }}</span>
            <span v-if="m.purpose" class="rounded-full bg-accent/10 text-accent px-2 py-px font-bold">{{ m.purpose }}</span>
            <span v-for="d in m.depts" :key="d" class="rounded-full bg-sunken border border-hairline px-2 py-px">{{ d }}</span>
            <span v-if="m.unit" class="text-muted">單位 {{ m.unit }}</span>
            <span v-if="m.supplier" class="text-muted">{{ m.supplier }}</span>
            <span v-if="m.notes" class="text-muted">{{ m.notes }}</span>
          </div>
        </div>
      </section>
    </div>

    <SideDrawer v-model="drawer" title="篩選">
      <template #actions>
        <button v-if="nFilters" @click="reset" class="text-sm text-muted">清除</button>
      </template>
      <ItemFilters ref="filterPanel" v-model="filters" v-model:open="open" v-model:group-by="groupBy"
        :facets="facets" class="bg-elevated px-2" />
    </SideDrawer>

    <BottomSearch v-model="q" placeholder="搜尋品名、院內碼、廠商、醫師、套組…" :filter-count="nFilters" @filter="drawer = true" />
  </div>
</template>
