<script setup lang="ts">
import DutyDate from '@shared/DutyDate.vue'
import { gas } from '../lib/api'
import { ref, computed, watch } from 'vue'
import { data, type DutyRow } from '../lib/data'
import { hisByName } from '../lib/records'
import { copy, telHref, useNow } from '../lib/ui'
import {
  NP_WARDS, VS_PRIMARY, VS_OTHERS, dutyDate, addDays, localDateKey, withCarriedNight, isOnDuty, isTimedShift, shiftLabel, normName,
} from '@shared/duty'

/** 首頁的今日值班（規則與桌機側邊欄共用 shared/duty） */
const now = useNow()
const view = ref('today')
const group = ref<'NP' | 'VS'>('NP')
const showOtherVs = ref(false)

const viewDate = computed(() => dutyDate(now.value, view.value))
const month = computed(() => localDateKey(viewDate.value).slice(0, 7))
const viewingToday = computed(() => localDateKey(viewDate.value) === localDateKey(now.value))
const extraRows = ref<DutyRow[]>([])
const loading = ref(false)
const failed = ref(false)
const retry = ref(0)
const customDate = computed(() => view.value !== 'today' && view.value !== 'tomorrow')

function selectDate(date: string) {
  view.value = date
  group.value = 'NP'
}

// 離線快取之外的月份只留在本頁，切月後忽略上一筆回應。
watch([month, () => data.duty[month.value], customDate, retry, () => data.meta.npDuty?.fetchedAt],
  async ([key, cached, custom], _, onCleanup) => {
    let cancelled = false
    onCleanup(() => { cancelled = true })
    extraRows.value = []
    failed.value = false
    loading.value = !cached && custom
    if (!loading.value) return
    try {
      const result = await gas<{ data: Record<string, { rows: DutyRow[] }> }>('getNpDutyMonths', { months: [key] })
      if (!cancelled) extraRows.value = result.data[key].rows
    } catch {
      if (!cancelled) failed.value = true
    } finally {
      if (!cancelled) loading.value = false
    }
  }, { immediate: true })

function rowsOf(date: Date): DutyRow[] {
  const key = localDateKey(date)
  const source = data.duty[key.slice(0, 7)] ?? extraRows.value
  return source.filter(r => r.duty_date.slice(0, 10) === key)
}

const rows = computed(() => withCarriedNight(
  rowsOf(viewDate.value),
  viewingToday.value && now.value.getHours() < 8 ? rowsOf(addDays(now.value, -1)) : [],
  now.value, viewingToday.value,
))
const units = computed<readonly string[]>(() => group.value === 'NP'
  ? NP_WARDS
  : showOtherVs.value ? [VS_PRIMARY, ...VS_OTHERS] : [VS_PRIMARY])
const hasAny = computed(() => rows.value.some(r => (group.value === 'NP' ? NP_WARDS : [VS_PRIMARY, ...VS_OTHERS] as readonly string[]).includes(r.ward)))
const wardRows = (w: string) => rows.value.filter(r => r.ward === w)
const on = (r: DutyRow & { carried: boolean }) => isOnDuty(r, now.value, viewingToday.value)
const his = (name: string) => hisByName.value.get(normName(name)) ?? ''
</script>

<template>
  <section>
    <div class="flex items-center justify-between gap-1 mb-2 flex-wrap">
      <h2 class="text-lg font-bold">值班查詢</h2>
      <DutyDate :date="viewDate" @select="selectDate" />
    </div>
    <div class="rounded-xl bg-elevated border border-hairline p-3">
      <div class="flex items-center gap-1 pb-2 text-sm font-bold">
        <button v-for="v in ['today', 'tomorrow']" :key="v" @click="view = v"
          class="h-11 px-3 rounded-lg" :class="view === v ? 'bg-accent/10 text-accent' : 'text-muted'">
          {{ v === 'today' ? '今日' : '明日' }}
        </button>
        <div class="flex-1" />
        <button v-for="g in (['NP', 'VS'] as const)" :key="g" @click="group = g"
          class="h-11 px-3 rounded-lg" :class="group === g ? 'bg-accent/10 text-accent' : 'text-muted'">{{ g }}</button>
      </div>
      <p v-if="loading" class="py-3 text-sm text-muted">讀取班表中…</p>
      <button v-else-if="failed" class="py-3 text-sm text-danger" @click="retry++">無法讀取班表，點此重試</button>
      <p v-else-if="!hasAny" class="py-3 text-sm text-muted">尚無 {{ group }} 值班資料</p>
      <div v-else class="divide-y divide-hairline border-t border-hairline">
        <div v-for="w in units" :key="w" class="py-2" :class="group === 'NP' ? 'flex gap-1' : ''">
          <span class="inline-block shrink-0 py-0.5 text-sm font-bold text-muted"
            :class="group === 'NP' ? 'w-7 text-center self-start mt-2' : 'mb-1'">{{ w }}</span>
          <div v-if="wardRows(w).length" class="flex-1 min-w-0 space-y-1">
            <div v-for="r in wardRows(w)" :key="`${r.duty_date}-${r.ward}-${r.shift}-${r.np_name}-${r.carried}`"
              class="flex items-center gap-1 rounded-lg px-1 min-h-11"
              :class="[viewingToday && isTimedShift(r) && !on(r) ? 'text-muted' : '']">
              <span class="shrink-0 text-xs font-bold w-6" :class="on(r) ? 'text-accent' : 'text-muted'">{{ shiftLabel(r) }}</span>
              <span class="flex-1 min-w-0">
                <span class="font-bold break-words">{{ r.np_name }}</span>
                <span v-if="on(r)" class="ml-1 text-xs font-bold text-success">值班中</span>
                <button v-if="his(r.np_name)" @click="copy(his(r.np_name), 'HIS 帳號')" class="block py-1 text-xs text-muted font-mono">HIS {{ his(r.np_name) }}</button>
              </span>
              <a v-if="telHref(r.extension)" :href="telHref(r.extension)" class="shrink-0 inline-flex items-center h-11 bg-accent/10 px-2 rounded-lg text-sm font-bold text-accent tabular-nums">撥打 {{ r.extension }}</a>
              <button v-else-if="r.extension" @click="copy(r.extension, '分機')" class="max-w-[45%] break-all min-h-11 bg-accent/10 px-2 rounded-lg text-sm font-bold text-accent tabular-nums">複製 {{ r.extension }}</button>
            </div>
          </div>
          <span v-else class="py-2.5 text-sm text-muted">未排</span>
        </div>
        <button v-if="group === 'VS'" @click="showOtherVs = !showOtherVs" class="w-full h-9 rounded-lg text-sm font-bold text-muted bg-sunken">
          {{ showOtherVs ? '▴ 收合其他科別' : `▾ 其他科別（${VS_OTHERS.length}）` }}
        </button>
      </div>
    </div>
  </section>
</template>
