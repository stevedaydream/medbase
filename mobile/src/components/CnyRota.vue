<script setup lang="ts">
import { ref, computed, watch } from 'vue'
import { sched, doc } from '../lib/sched'
import { addDays, dowOfDate, isCnyNormal } from '@shared/sched/calendar'
import { holidayShort } from '@shared/sched/holidayLabel'
import { cnyOrderIds } from '@shared/sched/engine/rotation'
import type { CnyDoc, HolidayDoc, Person } from '@shared/sched/types'

/**
 * 過年輪值（全外科，唯讀）：仿紙本輪值表，人員依春節輪序由上到下、每天一欄標 D／N。
 * 員工收到的 cny 由 GAS 附上輪序與姓名（員工的 people 只有自己群組）；排班者用完整 people 自己算。
 */
type Info = { name: string; unit: string; active: boolean; exemptCny: boolean }
type MobileCny = CnyDoc & { names?: Record<string, Info> }

const DOW = ['日', '一', '二', '三', '四', '五', '六']
const cny = computed<MobileCny>(() => doc<MobileCny>('cny') ?? { lastD: {}, log: [] })
const holidays = computed<HolidayDoc>(() => doc<HolidayDoc>('holidays') ?? { days: {}, workdays: [], cny: [] })
const people = computed(() => doc<Person[]>('people') ?? [])

const info = computed<Record<string, Info>>(() => cny.value.names
  ?? Object.fromEntries(people.value.map(p => [p.id, { name: p.name, unit: p.unit ?? '', active: p.active !== false, exemptCny: !!p.exemptCny }])))
const order = computed(() => cny.value.names ? (cny.value.order ?? []) : cnyOrderIds(cny.value, people.value))

const ranges = computed(() => [...holidays.value.cny].sort((a, b) => a.from.localeCompare(b.from)))
const todayStr = new Date().toLocaleDateString('sv-SE')
const sel = ref<string | null>(null)
watch(ranges, rs => {
  if (sel.value && rs.some(r => r.from === sel.value)) return
  sel.value = (rs.find(r => r.to >= todayStr) ?? rs[rs.length - 1])?.from ?? null
}, { immediate: true })
const range = computed(() => ranges.value.find(r => r.from === sel.value) ?? null)
const year = computed(() => range.value?.from.slice(0, 4) ?? '')

const days = computed(() => {
  const r = range.value
  if (!r) return []
  const out: string[] = []
  for (let d = r.from; d <= r.to; d = addDays(d, 1)) out.push(d)
  return out
})
const logOf = (d: string) => cny.value.log.find(e => e.date === d)
const normal = (d: string) => isCnyNormal(holidays.value, d)
const label = (d: string) => { const n = holidays.value.days[d]; return n ? holidayShort(n) : '' }
const mark = (id: string, d: string) => {
  const e = logOf(d)
  return [e?.D === id ? 'D' : '', e?.N === id ? 'N' : ''].filter(Boolean).join('/')
}

const me = computed(() => sched.me?.id ?? '')
const myDuties = computed(() => days.value.flatMap(d => { const m = mark(me.value, d); return m ? [{ d, m }] : [] }))
const inOrder = computed(() => order.value.includes(me.value))
const md = (d: string) => `${Number(d.slice(5, 7))}/${Number(d.slice(8))}`

/** 備註：新人從哪年開始值班、春節免輪、停用 */
function note(id: string): string {
  const p = info.value[id]
  const j = cny.value.join?.[id]
  if (p && !p.active) return '停用'
  if (p?.exemptCny) return '免輪'
  if (j && j.year > year.value) return `${j.year} 需值班`
  if (j && j.year === year.value) return `${j.year} 起值班${j.lead ? '・第一個輪' : ''}`
  return ''
}
</script>

<template>
  <section class="py-3">
    <p v-if="!ranges.length" class="py-12 text-center text-sm text-muted">尚未設定春節輪值區間</p>
    <template v-else>
      <div v-if="ranges.length > 1" class="flex gap-2 px-4 mb-3 overflow-x-auto">
        <button v-for="r in ranges" :key="r.from" @click="sel = r.from"
          class="shrink-0 h-9 px-3 rounded-xl border text-sm font-bold"
          :class="sel === r.from ? 'border-accent text-accent bg-surface' : 'border-hairline text-muted'">{{ r.from.slice(0, 4) }} 年</button>
      </div>

      <h2 class="px-4 font-bold">{{ year }} 年過年輪值表</h2>
      <p class="px-4 text-xs text-muted">{{ md(range!.from) }}～{{ md(range!.to) }}・病房合併，依過年輪序每天 D、N 各一人</p>

      <!-- 我的過年班 -->
      <div v-if="me" class="mx-4 mt-3 p-4 rounded-2xl bg-surface border border-hairline text-sm">
        <div class="text-xs text-muted mb-1">我的過年班</div>
        <div v-if="myDuties.length" class="flex flex-wrap gap-2">
          <span v-for="x in myDuties" :key="x.d" class="px-2 py-1 rounded-lg bg-sunken font-bold">
            {{ md(x.d) }}（{{ DOW[dowOfDate(x.d)] }}{{ label(x.d) ? `・${label(x.d)}` : '' }}）<span class="text-accent">{{ x.m }}</span>
          </span>
        </div>
        <div v-else class="text-fg-secondary">{{ inOrder ? `今年沒有輪到${note(me) ? `（${note(me)}）` : ''}` : '不在過年輪序中' }}</div>
      </div>

      <!-- 輪值表 -->
      <div class="mt-3 overflow-x-auto">
        <table class="text-xs border-separate border-spacing-0 mx-4">
          <thead>
            <tr>
              <th class="sticky left-0 z-10 bg-sunken px-2 py-1 text-left text-muted font-normal min-w-24">姓名</th>
              <th v-for="d in days" :key="d" class="px-1 py-1 text-center font-normal min-w-11" :class="normal(d) ? 'text-muted' : ''">
                <div class="font-bold">{{ md(d) }}</div>
                <div class="text-muted">{{ DOW[dowOfDate(d)] }}</div>
                <div class="text-danger leading-tight">{{ normal(d) ? '上班' : label(d) }}</div>
              </th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="(id, i) in order" :key="id" :class="id === me ? 'text-accent' : ''">
              <td class="sticky left-0 z-10 px-2 py-1.5 border-t border-hairline whitespace-nowrap"
                :class="id === me ? 'bg-surface font-bold shadow-[inset_3px_0_0_var(--color-accent)]' : 'bg-sunken'">
                <span class="inline-block w-5 text-muted font-normal">{{ i + 1 }}</span><span :class="info[id] && (!info[id].active || info[id].exemptCny) ? 'opacity-50' : ''">{{ info[id]?.name ?? '?' }}</span>
                <div v-if="note(id)" class="pl-5 text-[10px] text-danger leading-tight">{{ note(id) }}</div>
              </td>
              <td v-for="d in days" :key="d" class="px-1 py-1.5 border-t border-l border-hairline text-center font-bold text-sm"
                :class="[id === me ? 'bg-surface' : '', normal(d) ? 'opacity-40' : '', mark(id, d) ? 'text-accent' : '']">{{ mark(id, d) }}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <p class="px-4 mt-2 text-xs text-muted">表上的班會自動預填進每個人的班表（灰底🔒）。輪序與新人設定由 super 在桌機「月份與輪值」維護。</p>
    </template>
  </section>
</template>
