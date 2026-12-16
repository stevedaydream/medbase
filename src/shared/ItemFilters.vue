<script setup lang="ts">
import { computed, ref } from "vue";
import {
  filterOptions, filterSetGroups, groupState, toggleGroup, toggleFilter,
  type Dim, type Filters, type GroupBy, type Key, type facetOptions,
} from "./itemsSearch";

const props = defineProps<{ facets: ReturnType<typeof facetOptions>; loading?: boolean; visibleSetCount?: number }>();
const filters = defineModel<Filters>({ required: true });
const open = defineModel<Record<Dim, boolean>>("open", { required: true });
const groupBy = defineModel<GroupBy>("groupBy", { required: true });
const sections = [
  { key: "dept", title: "科別", placeholder: "搜尋科別" },
  { key: "purpose", title: "用途", placeholder: "搜尋用途" },
  { key: "set", title: "品項套組", placeholder: "搜尋術式、醫師或套組" },
] as const;
const setFirst = [sections[2], sections[0], sections[1]];
const modes = [
  { key: "procedure", label: "依術式" },
  { key: "doctor", label: "依醫師" },
] as const;
const queries = ref({ dept: "", purpose: "", set: "" });
const options = computed(() => ({
  dept: filterOptions(props.facets.dept, queries.value.dept, filters.value.dept),
  purpose: filterOptions(props.facets.purpose, queries.value.purpose, filters.value.purpose),
}));
const groups = computed(() => filterSetGroups(props.facets.setGroups, queries.value.set, filters.value.set));
const totals = computed(() => ({
  dept: props.facets.dept.length,
  purpose: props.facets.purpose.length,
  set: props.visibleSetCount ?? props.facets.setGroups.reduce((sum, group) => sum + group.setIds.length, 0),
}));

function clear(dim: Dim) {
  filters.value = { ...filters.value, [dim]: new Set() };
  queries.value[dim] = "";
}

function selectGroup(ids: Key[]) {
  filters.value = { ...filters.value, set: toggleGroup(filters.value.set, ids) };
}

function resetQueries() {
  queries.value = { dept: "", purpose: "", set: "" };
}
defineExpose({ resetQueries });
</script>

<template>
  <div class="divide-y divide-hairline">
    <section v-for="{ key, title, placeholder } in ($slots.setList ? setFirst : sections)" :key="key">
      <div class="sticky top-0 z-10 flex items-center bg-elevated px-2">
        <button @click="open = { ...open, [key]: !open[key] }" :aria-expanded="open[key]"
          class="flex items-center flex-1 gap-1.5 py-3 text-sm font-bold cursor-pointer hover:text-accent">
          <svg aria-hidden="true" viewBox="0 0 16 16" class="size-4 text-muted" :class="{ 'rotate-90': open[key] }">
            <path d="M6 3l5 5-5 5" fill="none" stroke="currentColor" stroke-width="1.6" />
          </svg>
          {{ title }}
          <span v-if="filters[key].size" class="text-xs bg-accent/10 text-accent rounded-md px-1.5">
            已選 {{ filters[key].size }}
          </span>
          <span v-else class="text-xs text-muted font-normal">{{ totals[key] }}</span>
        </button>
        <button v-if="filters[key].size || queries[key]" @click="clear(key)"
          :aria-label="`清除${title}`" class="px-1 py-2 text-xs text-accent cursor-pointer hover:underline">清除</button>
      </div>
      <div v-if="open[key]" class="px-2 pb-3 space-y-2">
        <div v-if="key === 'set'" class="flex rounded-lg bg-sunken p-1" role="group" aria-label="套組分組方式">
          <button v-for="mode in modes" :key="mode.key" :aria-pressed="groupBy === mode.key" @click="groupBy = mode.key"
            class="flex-1 rounded-md py-1.5 text-sm font-semibold cursor-pointer"
            :class="groupBy === mode.key ? 'bg-elevated text-accent shadow-sm' : 'text-muted'">{{ mode.label }}</button>
        </div>
        <slot v-if="key === 'set' && $slots.setList" name="setList" />
        <template v-else>
          <input v-if="totals[key] > 8 || queries[key]" v-model="queries[key]" type="search"
            :placeholder="placeholder" :aria-label="placeholder" @keydown.esc="queries[key] = ''"
            class="w-full h-10 px-2 rounded-lg bg-surface border border-hairline text-sm placeholder-muted focus:outline-accent" />
          <p v-if="!totals[key]" class="text-sm text-muted">{{ loading ? '載入中…' : '尚無' + title }}</p>
          <template v-else-if="key === 'set'">
            <p v-if="!groups.length" class="text-sm text-muted">找不到符合的套組</p>
            <div v-for="g in groups" :key="g.title" class="space-y-1.5">
              <button class="option w-full font-semibold" :aria-pressed="groupState(filters.set, g.setIds) === 'some' ? 'mixed' : groupState(filters.set, g.setIds) === 'all'"
                :title="`切換 ${g.title} 的全部套組`" @click="selectGroup(g.setIds)">
                <span>{{ g.title }}<small v-if="g.setIds.length === 1" class="block font-normal">{{ g.options[0].label }}</small></span>
                <small v-if="g.setIds.length > 1">{{ g.setIds.filter(id => filters.set.has(id)).length }}/{{ g.setIds.length }} 組</small>
                <small>{{ g.count }} 筆</small>
              </button>
              <div v-if="g.setIds.length > 1" class="ml-2 pl-2 border-l border-hairline flex flex-wrap gap-1.5">
                <button v-for="o in g.options" :key="o.key" class="option" :aria-pressed="filters.set.has(o.key)"
                  @click="filters = toggleFilter(filters, 'set', o.key)">
                  <span>{{ o.label }}</span><small>{{ o.count }}</small>
                </button>
              </div>
            </div>
          </template>
          <div v-else class="flex flex-wrap gap-1.5">
            <p v-if="!options[key].length" class="text-sm text-muted">找不到符合的{{ title }}</p>
            <button v-for="o in options[key]" :key="o.key" class="option" :aria-pressed="filters[key].has(o.key)"
              @click="filters = toggleFilter(filters, key, o.key)">
              <span>{{ o.label }}</span><small>{{ o.count }}</small>
            </button>
          </div>
        </template>
      </div>
    </section>
  </div>
</template>

<style scoped>
.option {
  display: inline-flex;
  align-items: center;
  gap: .4rem;
  min-height: 2rem;
  max-width: 100%;
  padding: .3rem .5rem;
  border: 1px solid var(--color-hairline);
  border-radius: .5rem;
  background: var(--color-surface);
  color: var(--color-fg-secondary);
  font-size: .82rem;
  text-align: left;
  cursor: pointer;
}
.option span { flex: 1; overflow-wrap: anywhere; }
.option small { flex-shrink: 0; font-size: .72rem; font-variant-numeric: tabular-nums; color: var(--color-muted); }
.option:hover, .option:focus-visible { border-color: var(--color-accent); }
.option[aria-pressed="true"] { background: var(--color-accent); color: var(--color-elevated); }
.option[aria-pressed="mixed"] { color: var(--color-accent); border-color: currentColor; background: var(--color-elevated); }
.option[aria-pressed="true"] small, .option[aria-pressed="mixed"] small { color: inherit; }
@media (pointer: coarse) {
  button { min-height: 44px; }
  .option { min-height: 44px; font-size: .95rem; }
}
</style>
