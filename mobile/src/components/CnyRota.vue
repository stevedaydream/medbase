<script setup lang="ts">
import { ref, computed, watch } from 'vue'
import { sched, doc } from '../lib/sched'
import { saveCny } from '../lib/schedOps'
import { toast } from '../lib/ui'
import { parseCnyOrderText, addCnyNewcomer, nextCnyYear } from '@shared/sched/cnyOrder'
import { addDays, dowOfDate, isCnyNormal, ymOfDate, cnyDutyRanges } from '@shared/sched/calendar'
import { cnyDayLabel } from '@shared/sched/holidayLabel'
import { cnyOrderIds } from '@shared/sched/engine/rotation'
import type { CnyDoc, HolidayDoc, Person } from '@shared/sched/types'

/**
 * 過年輪值（全外科）：仿紙本輪值表，人員依春節輪序由上到下、每天一欄標 D／N。
 * 員工收到的 cny 由 GAS 附上輪序與姓名（員工的 people 只有自己群組）；排班者用完整 people 自己算。
 * super 可貼上名單、加入新人、設定去年最後一天白八（存回後重算各群組預填，同桌機「月份與輪值」）。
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

/** 實際輪值區間（從關病房那天起算） */
const ranges = computed(() => cnyDutyRanges(holidays.value))
const closeDays = computed(() => holidays.value.cnyCloseDays ?? 0)
const todayStr = new Date().toLocaleDateString('sv-SE')
const sel = ref<string | null>(null)
watch(ranges, rs => {
  if (sel.value && rs.some(r => r.from === sel.value)) return
  sel.value = (rs.find(r => r.to >= todayStr) ?? rs[rs.length - 1])?.from ?? null
}, { immediate: true })
const range = computed(() => ranges.value.find(r => r.from === sel.value) ?? null)
const year = computed(() => range.value?.year ?? '')

const days = computed(() => {
  const r = range.value
  if (!r) return []
  const out: string[] = []
  for (let d = r.from; d <= r.to; d = addDays(d, 1)) out.push(d)
  return out
})
const logOf = (d: string) => cny.value.log.find(e => e.date === d)
const normal = (d: string) => isCnyNormal(holidays.value, d)
/** 除夕、初一、初二…（依假日表的除夕推算） */
const label = (d: string) => cnyDayLabel(holidays.value, d)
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

// ── super 編輯 ──
const isSuper = computed(() => sched.me?.role === 'super')
const editing = ref(false)
const busy = ref(false)
const paste = ref('')
const prevYear = computed(() => String(Number(year.value) - 1))
const newYear = ref(nextCnyYear(holidays.value.cny, todayStr))
/** 尚未加入獨立輪序的在職、非免輪人員 */
const outside = computed(() => {
  if (!cny.value.order) return []
  const inOrder = new Set(cny.value.order)
  return [...people.value].sort((a, b) => a.order - b.order).filter(p => p.active && !p.exemptCny && !inOrder.has(p.id))
})
/** 受影響的第一個月：今天之後最近一次春節所在月份 */
const fromYm = () => { const r = ranges.value.find(x => x.to >= todayStr); return r ? ymOfDate(r.from) : null }
async function save(next: CnyDoc | null, reason: string, from = fromYm(), h?: HolidayDoc) {
  busy.value = true
  try {
    const r = await saveCny(next, reason, from, h)
    toast(r.notices ? `已更新並重算預填，覆蓋 ${r.notices} 筆預班（已通知）` : '已更新並重算預填')
    return true
  } catch (e) {
    toast(`更新失敗：${(e as Error).message}`)
    return false
  } finally {
    busy.value = false
  }
}
async function applyPaste() {
  const r = parseCnyOrderText(paste.value, people.value)
  if (!r.order.length) { toast('沒有比對到任何人員'); return }
  if (r.unknown.length && !confirm(`以下名字在人員名單找不到，會略過：\n${r.unknown.join('、')}\n\n仍要套用？`)) return
  if (await save({ ...cny.value, order: r.order, join: r.join }, `春節輪序改為貼上的名單（${r.order.length} 人，手機）`)) paste.value = ''
}
const addNew = (id: string, mode: 'bottom' | 'lead') => save(addCnyNewcomer(cny.value, people.value, id, newYear.value, mode),
  `春節輪序加入新人 ${info.value[id]?.name ?? id}（${newYear.value} 起，${mode === 'lead' ? '第一個輪' : '排最下面'}）`)
/** 關病房：放假前幾天開始輪值；從新舊兩種算法中較早的那天開始重算 */
function setCloseDays(v: string) {
  const n = Math.max(0, Math.min(7, Math.trunc(Number(v) || 0)))
  if (n === closeDays.value) return
  const r = holidays.value.cny.slice().sort((a, b) => a.from.localeCompare(b.from)).find(x => x.to >= todayStr)
  const from = r ? ymOfDate(addDays(r.from, -Math.max(n, closeDays.value))) : null
  void save(null, n ? `春節輪值改從關病房算（放假前 ${n} 天，手機）` : '春節輪值改回從放假第一天算（手機）', from, { ...holidays.value, cnyCloseDays: n })
}
function setLastD(id: string) {
  void save({ ...cny.value, lastD: { ...cny.value.lastD, [prevYear.value]: id || null } }, `春節輪序起點調整（${prevYear.value} 最後一天白八）`)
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
      <p class="px-4 text-xs text-muted">{{ md(range!.from) }}～{{ md(range!.to) }}{{ closeDays ? `（放假前 ${closeDays} 天關病房起算）` : '' }}・病房合併，依過年輪序每天 D、N 各一人</p>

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

      <!-- super：編輯輪序 -->
      <div v-if="isSuper" class="mx-4 mt-3">
        <button class="w-full h-10 rounded-xl border border-hairline bg-surface text-sm font-bold text-accent" @click="editing = !editing">
          {{ editing ? '收起編輯' : '編輯過年輪序' }}
        </button>
        <div v-if="editing" class="mt-2 p-4 rounded-2xl bg-surface border border-hairline text-sm space-y-4">
          <div class="space-y-2">
            <div class="font-bold">貼上名單</div>
            <p class="text-xs text-muted">每行一人，由上到下就是輪序；可帶序號。名字後加「(2028需值班)」表示 2028 年起才值班、那年第一天由他起輪。套用後全院各群組會重新預填。</p>
            <textarea v-model="paste" rows="8" class="w-full p-3 rounded-xl bg-sunken border border-hairline text-base"
              placeholder="1 王小明&#10;2 陳小華 (2028需值班)&#10;3 林小美"></textarea>
            <button class="w-full h-10 rounded-xl bg-accent text-white font-bold disabled:opacity-40" :disabled="busy || !paste.trim()" @click="applyPaste">
              {{ busy ? '更新中…' : '套用名單' }}
            </button>
          </div>
          <div class="space-y-1">
            <div class="font-bold">關病房</div>
            <p class="text-xs text-muted">值班從關病房那天起算：整段比放假提前這幾天、天數不變。0＝從放假第一天算。</p>
            <label class="flex items-center gap-2">放假前
              <select class="h-10 px-2 rounded-xl bg-sunken border border-hairline text-base" :disabled="busy"
                :value="closeDays" @change="setCloseDays(($event.target as HTMLSelectElement).value)">
                <option v-for="n in 8" :key="n" :value="n - 1">{{ n - 1 }}</option>
              </select>
              天關病房</label>
          </div>
          <div class="space-y-1">
            <div class="font-bold">{{ prevYear }} 年春節最後一天白八</div>
            <p class="text-xs text-muted">{{ year }} 年 D 從這個人的下一位接（新人起輪的那年除外）。第一天的 N 由今年最後一天的 D 值，每人 1D1N</p>
            <select class="w-full h-10 px-2 rounded-xl bg-sunken border border-hairline text-base" :disabled="busy"
              :value="cny.lastD[prevYear] ?? ''" @change="setLastD(($event.target as HTMLSelectElement).value)">
              <option value="">—</option>
              <option v-for="id in order" :key="id" :value="id">{{ info[id]?.name ?? id }}</option>
            </select>
          </div>
          <div v-if="outside.length" class="space-y-2">
            <div class="font-bold">尚未加入輪序（{{ outside.length }} 人）</div>
            <label class="flex items-center gap-2 text-xs text-muted">從
              <input v-model="newYear" inputmode="numeric" maxlength="4" class="w-16 h-8 px-2 rounded-lg bg-sunken border border-hairline text-base text-fg" />
              年春節開始值班</label>
            <div v-for="p in outside" :key="p.id" class="flex items-center gap-2">
              <span class="flex-1 truncate">{{ p.name }}<span class="text-muted">（{{ p.unit || '外單位' }}）</span></span>
              <button class="h-8 px-2 rounded-lg border border-hairline text-xs disabled:opacity-40" :disabled="busy || !/^\d{4}$/.test(newYear)" @click="addNew(p.id, 'bottom')">排最下面</button>
              <button class="h-8 px-2 rounded-lg border border-hairline text-xs disabled:opacity-40" :disabled="busy || !/^\d{4}$/.test(newYear)" @click="addNew(p.id, 'lead')">{{ newYear }} 第一個輪</button>
            </div>
          </div>
        </div>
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
                <div class="leading-tight" :class="normal(d) ? 'text-muted' : 'text-danger font-bold'">{{ label(d) }}</div>
                <div v-if="normal(d)" class="text-muted leading-tight">上班</div>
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
      <p class="px-4 mt-2 text-xs text-muted">表上的班會自動預填進每個人的班表（灰底🔒）。輪序與新人設定由 super 維護（手機「編輯過年輪序」或桌機「月份與輪值」）。</p>
    </template>
  </section>
</template>
