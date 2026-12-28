<script setup lang="ts">
import { ref, computed, shallowRef, watch, watchEffect, onMounted, nextTick } from 'vue'
import { useRoute } from 'vue-router'
import PageHeader from '../components/PageHeader.vue'
import { gas, ApiError } from '../lib/api'
import { kvGet, kvSet } from '../lib/kv'
import { session } from '../lib/session'
import { toast } from '../lib/ui'
import { usePullRefresh } from '../lib/pull'
import { sched, syncSchedDocs, loadSchedCache, doc, setMyPrebook, markNoticesRead, isStaff, myGroup, setActiveGroup } from '../lib/sched'
import SheetVersion from '../components/SheetVersion.vue'
import ScheduleStaff from '../components/ScheduleStaff.vue'
import ScheduleCalendar from '../components/ScheduleCalendar.vue'
import LeaveStats from '../components/LeaveStats.vue'
import SwapCreate from '../components/SwapCreate.vue'
import SwapInbox from '../components/SwapInbox.vue'
import CnyRota from '../components/CnyRota.vue'
import { shiftColor, loadMyColors } from '../lib/shiftColors'
import { hasScheduleWidget, otherWidgetMonths, scheduleWidgetSnapshot, sendOtherWidgetMonth, sendScheduleWidget } from '../lib/scheduleWidget'
import { isHexColor } from '@shared/sched/palette'
import { dayTypeOf, daysIn, dateStr } from '@shared/sched/calendar'
import { dayMark } from '@shared/sched/holidayLabel'
import { HOSPITAL_LEAVE_URL } from '@shared/sched/holidayImport'
import {
  BLANK_BY_DAYTYPE, CONSTRAINT_MARKS, cellKey,
  type ShiftDef, type PrebookDoc, type EstDoc, type HolidayDoc, type NoticeItem,
} from '@shared/sched/types'

/** 班表（ADR-015）：我的班、全部班表（已發布）、預班（開放中的月份，登記自己的）、過年輪值（全外科，唯讀） */
type Tab = 'mine' | 'all' | 'pre' | 'cny' | 'staff'
const route = useRoute()
const tab = ref<Tab>(route.query.tab === 'all' ? 'all' : 'mine')
const DOW = ['日', '一', '二', '三', '四', '五', '六']
const today = new Date()
const ym = (y: number, m: number) => `${y}${String(m).padStart(2, '0')}`
function shiftMonth(y: number, m: number, d: number) { const t = new Date(y, m - 1 + d, 1); return { y: t.getFullYear(), m: t.getMonth() + 1 } }

onMounted(async () => { await loadSchedCache(); void syncSchedDocs(); void loadMyColors() })

// 群組（ADR-025）：不在名單或未分組看不到任何班表；super 在排班分頁切換的群組，回到個人分頁時切回自己的群組
const denied = computed(() => sched.loaded && !!sched.lastSyncAt && !sched.syncing && !myGroup())
watch([tab, () => sched.group], () => {
  if (tab.value !== 'staff' && sched.group && myGroup() && sched.group !== myGroup()) void setActiveGroup(myGroup())
}, { immediate: true })

// ── 共用文件 ─────────────────────────────────────────────────────
const shifts = computed(() => doc<ShiftDef[]>('shifts') ?? [])
const holidays = computed<HolidayDoc>(() => doc<HolidayDoc>('holidays') ?? { days: {}, workdays: [], cny: [] })
const people = computed(() => doc<{ id: string; name: string }[]>('people') ?? [])
const nameOf = (id: string) => people.value.find(p => p.id === id)?.name ?? '?'
/** 班別顏色：個人自選優先，否則用單位設定 */
function codeStyle(code: string | null) {
  if (!code) return {}
  const c = shiftColor(code, shifts.value)
  if (!c) return (CONSTRAINT_MARKS as readonly string[]).includes(code) ? { color: 'var(--color-danger)' } : {}
  return { backgroundColor: c.bg, color: c.text }
}
/** 有班別顏色的格子整格上色 */
const hasColor = (code: string | null) => !!shiftColor(code, shifts.value)

// ── 已發布班表（我的班、全部班表）──────────────────────────────────
const sy = ref(today.getFullYear()), sm = ref(today.getMonth() + 1)
const sYM = computed(() => ym(sy.value, sm.value))
interface Row { name: string; days: (string | null)[] }
const rows = ref<Row[]>([])
/** 畫面上這份班表的發布版本（雲端寫入時間），與 rows 一起更新 */
const sVersion = ref('')
const sStatus = computed(() => doc<EstDoc>(`est:${sYM.value}`)?.status)
const sLoading = ref(false)
const sError = ref('')
function moveS(d: number) { const t = shiftMonth(sy.value, sm.value, d); sy.value = t.y; sm.value = t.m }
const sDays = computed(() => new Date(sy.value, sm.value, 0).getDate())

function parseSheet(values: (string | number)[][]): Row[] {
  return values.slice(1).filter(r => String(r[0] ?? '').trim()).map(r => ({
    name: String(r[0]),
    days: Array.from({ length: 31 }, (_, i) => { const v = r[i + 1]; return v != null && v !== '' ? String(v) : null }),
  }))
}
/**
 * 已發布班表：先顯示手機暫存；雲端版本（同步時取得，ADR-022）與暫存相同就不重新下載。
 * 雲端還沒有這個月的分頁時不下載；force（下拉更新）一律重新下載。
 */
interface CachedSheet { rows: Row[]; version: string }
/** 小工具各月份的班表；rows 為 null 表示該月沒有已發布班表 */
const widgetSheets = shallowRef<Record<string, { generation: number; rows: Row[] | null }>>({})
function setWidgetSheet(month: string, generation: number, sheetRows: Row[] | null) {
  widgetSheets.value = { ...widgetSheets.value, [month]: { generation, rows: sheetRows } }
}
const widgetCalendar = shallowRef<typeof import('../lib/widgetCalendar')>()
if (hasScheduleWidget()) {
  void import('../lib/widgetCalendar').then(calendar => { widgetCalendar.value = calendar }).catch(() => {})
}
async function loadSchedule(force = false) {
  sError.value = ''
  const ym = sYM.value
  const generation = session.generation
  const key = `schedule:${ym}`
  const raw = await kvGet<CachedSheet | Row[]>(key)
  const cached: CachedSheet | null = Array.isArray(raw) ? { rows: raw, version: '' } : raw ?? null
  if (ym !== sYM.value || generation !== session.generation) return
  rows.value = cached?.rows ?? []
  sVersion.value = cached?.version ?? ''
  const versions = sched.sheetVersions
  const remoteVer = versions?.[`Schedule_${ym}`] ?? ''
  if (!force && versions) {
    if (!remoteVer) { sLoading.value = false; return }
    if (cached?.version === remoteVer) { sLoading.value = false; return }
  }
  sLoading.value = !cached
  try {
    const r = await gas<{ data: (string | number)[][]; version?: string }>('getSchedule', { sheetName: `Schedule_${ym}` })
    if (ym !== sYM.value || generation !== session.generation) return
    rows.value = parseSheet(r.data ?? [])
    sVersion.value = r.version ?? ''
    if (hasScheduleWidget() && ym === currentWidgetMonth()) {
      setWidgetSheet(ym, generation, rows.value)
    }
    await kvSet(key, { rows: JSON.parse(JSON.stringify(rows.value)), version: r.version ?? '' })
  } catch (e) {
    if (ym !== sYM.value || generation !== session.generation) return
    const absent = (e as Error).message.includes('不存在')
    if (absent && hasScheduleWidget() && ym === currentWidgetMonth()) {
      sendScheduleWidget(null)
      setWidgetSheet(ym, generation, null)
    }
    if (!(e instanceof ApiError && e.code === 'OFFLINE') && !cached) sError.value = absent ? '' : (e as Error).message
    if (!cached) rows.value = []
  } finally {
    if (ym === sYM.value && generation === session.generation) sLoading.value = false
  }
}
watch(sYM, month => loadSchedule(hasScheduleWidget() && month === currentWidgetMonth()), { immediate: true })
// 同步後雲端版本變了（別人發布或修改）才重新下載
watch(() => sched.sheetVersions?.[`Schedule_${sYM.value}`], (v, old) => { if (v && v !== old) void loadSchedule() })

const myName = computed(() => sched.me?.name ?? session.user?.name ?? '')
const isMine = (name: string) => !!myName.value && name.replace(/^[A-Z]/, '').trim() === myName.value
const myRow = computed(() => rows.value.find(r => isMine(r.name)) ?? null)
const sortedRows = computed(() => [...rows.value].sort((a, b) => Number(isMine(b.name)) - Number(isMine(a.name))))
const isToday = (y: number, m: number, d: number) => y === today.getFullYear() && m === today.getMonth() + 1 && d === today.getDate()
/** 國定假日、春節輪值區間、補班日的標記（簡寫） */
const markOf = (y: number, m: number, d: number) => dayMark(holidays.value, dateStr(ym(y, m), d))
function dowClass(y: number, m: number, d: number) {
  const mk = markOf(y, m, d)
  if (mk) return mk.red ? 'text-danger' : 'text-muted'
  const w = new Date(y, m - 1, d).getDay()
  return w === 0 ? 'text-danger' : w === 6 ? 'text-accent' : 'text-muted'
}
/** 空白格：平日 S1、週六 H3 */
function effective(y: number, m: number, d: number, v: string | null) {
  return v || BLANK_BY_DAYTYPE[dayTypeOf(ym(y, m), d, holidays.value)] || ''
}

function currentWidgetMonth() {
  const date = new Date()
  return ym(date.getFullYear(), date.getMonth() + 1)
}

function widgetSnapshot(month: string, sheetRows: Row[] | null) {
  const matches = sheetRows?.filter(r => isMine(r.name)) ?? []
  if (matches.length !== 1) return null
  const y = Number(month.slice(0, 4)), m = Number(month.slice(4))
  let hours = 0
  const days = Array.from({ length: daysIn(month) }, (_, i) => {
    const code = effective(y, m, i + 1, matches[0].days[i])
    const color = shiftColor(code, shifts.value)
    const calendar = widgetCalendar.value?.widgetCalendarDay(y, m, i + 1)
    const mark = markOf(y, m, i + 1) ?? (calendar?.observance ? { label: calendar.observance, red: false } : null)
    hours += shifts.value.find(s => s.code === code)?.hours ?? 0
    return {
      code,
      bg: isHexColor(color?.bg) ? color.bg : '#e5e7eb',
      text: isHexColor(color?.text) ? color.text : '#374151',
      ...(calendar?.lunar ? { lunar: calendar.lunar } : {}),
      ...(calendar?.reminder ? { reminder: calendar.reminder } : {}),
      ...(calendar?.good ? { good: calendar.good } : {}),
      ...(calendar?.bad ? { bad: calendar.bad } : {}),
      ...(mark ? { mark } : {}),
    }
  })
  return scheduleWidgetSnapshot(month, days, hours)
}

/** 分組同步完成，且目前看的是自己的群組 */
const widgetReady = computed(() => !!session.user && !!session.token && !sched.syncing && !!sched.me
  && sched.me.id === session.user.personId && sched.group === myGroup())

/** 同時下載小工具要切換的其他月份（逐一下載時，中途離開 App 會缺後面的月份）；版本與手機暫存相同就不重新下載 */
async function loadWidgetMonths() {
  const versions = sched.sheetVersions
  if (!hasScheduleWidget() || !widgetReady.value || !versions) return
  const generation = session.generation
  await Promise.all(otherWidgetMonths(currentWidgetMonth()).map(async month => {
    const version = versions[`Schedule_${month}`]
    let sheetRows: Row[] | null = null
    if (version) {
      const key = `schedule:${month}`
      const cached = await kvGet<CachedSheet | Row[]>(key)
      if (cached && !Array.isArray(cached) && cached.version === version) sheetRows = cached.rows
      else {
        try {
          const r = await gas<{ data: (string | number)[][]; version?: string }>('getSchedule', { sheetName: `Schedule_${month}` })
          if (generation !== session.generation) return
          sheetRows = parseSheet(r.data ?? [])
          await kvSet(key, { rows: sheetRows, version: r.version ?? '' })
        } catch { return }
      }
    }
    if (generation !== session.generation || versions !== sched.sheetVersions) return
    setWidgetSheet(month, generation, sheetRows)
  }))
}
watch(() => widgetReady.value ? sched.sheetVersions : null, () => void loadWidgetMonths(), { immediate: true })

watchEffect(() => {
  const current = currentWidgetMonth()
  const sheet = widgetSheets.value[current]
  if (!widgetReady.value || sheet?.generation !== session.generation) return
  // 當月沒有資料時送出的 null 會清空小工具，所以其他月份一律接在當月之後重送。
  sendScheduleWidget(widgetSnapshot(current, sheet.rows))
  for (const month of otherWidgetMonths(current)) {
    const other = widgetSheets.value[month]
    if (other?.generation === session.generation) sendOtherWidgetMonth(month, widgetSnapshot(month, other.rows))
  }
})
const myStats = computed(() => {
  if (!myRow.value) return null
  const counts: Record<string, number> = {}
  let hours = 0
  for (let d = 1; d <= sDays.value; d++) {
    const c = effective(sy.value, sm.value, d, myRow.value.days[d - 1])
    if (!c) continue
    counts[c] = (counts[c] ?? 0) + 1
    hours += shifts.value.find(s => s.code === c)?.hours ?? 0
  }
  return { counts, hours }
})

/** 全部班表：點名字標示整行，再點一次取消；換月份時清除 */
const markedRow = ref('')
const toggleRow = (name: string) => { markedRow.value = markedRow.value === name ? '' : name }
watch(sYM, () => { markedRow.value = '' })

const tableBox = ref<HTMLElement | null>(null)
watch([rows, tableBox, tab], async () => {
  if (tab.value !== 'all' || !tableBox.value || !rows.value.length || !isToday(sy.value, sm.value, today.getDate())) return
  await nextTick()
  tableBox.value.scrollLeft = Math.max(0, (today.getDate() - 3) * 36)
})

// ── 預班 ─────────────────────────────────────────────────────────
const openYms = computed(() => Object.keys(sched.docs).filter(k => k.startsWith('est:'))
  .map(k => doc<EstDoc>(k)!).filter(e => e.status === 'open').map(e => e.ym).sort())
const pYM = ref('')
watch(openYms, list => { if (!list.includes(pYM.value)) pYM.value = list[0] ?? '' }, { immediate: true })
const pIdx = computed(() => openYms.value.indexOf(pYM.value))
const est = computed(() => doc<EstDoc>(`est:${pYM.value}`))
const prebook = computed(() => doc<PrebookDoc>(`prebook:${pYM.value}`))
const pY = computed(() => Number(pYM.value.slice(0, 4))), pM = computed(() => Number(pYM.value.slice(4)))
const pDays = computed(() => pYM.value ? daysIn(pYM.value) : 0)
const offCodes = computed(() => new Set(shifts.value.filter(s => s.takesOff).map(s => s.code)))

function cellOf(personId: string, d: number) {
  return prebook.value?.cells[cellKey(personId, d)]
}
const myCell = (d: number) => sched.me ? cellOf(sched.me.id, d) : undefined
/** 系統預填（輪序）；週日／國定假日自動補的 OFF 另外處理 */
const isLocked = (d: number) => { const c = myCell(d); return c?.src === 'sys' && !!c.v && !c.auto }
const isAuto = (d: number) => { const c = myCell(d); return c?.src === 'sys' && !!c.v && !!c.auto }
/** 當天所有人的預班（公開，唯讀） */
function dayEntries(d: number) {
  const out: { id: string; name: string; v: string; sys: boolean }[] = []
  for (const [k, c] of Object.entries(prebook.value?.cells ?? {})) {
    const [pid, day] = k.split('|')
    if (Number(day) !== d || !c.v) continue
    out.push({ id: pid, name: nameOf(pid), v: c.v, sys: c.src === 'sys' && !c.auto })
  }
  return out.sort((a, b) => Number(offCodes.value.has(b.v)) - Number(offCodes.value.has(a.v)) || a.name.localeCompare(b.name))
}
const offCount = (d: number) => dayEntries(d).filter(e => offCodes.value.has(e.v)).length
const myOffBooked = computed(() => {
  if (!sched.me) return 0
  let n = 0
  for (let d = 1; d <= pDays.value; d++) { const v = myCell(d)?.v; if (v && offCodes.value.has(v)) n++ }
  return n
})
const myAutoOff = computed(() => Array.from({ length: pDays.value }, (_, i) => i + 1).filter(isAuto).length)
/** 遠期月份（ADR-020）只能登記休假類與限制註記 */
const far = computed(() => est.value?.prefilled === false)
const bookCodes = computed(() => [...shifts.value.filter(s => far.value ? s.takesOff : !s.reducesOff).map(s => s.code), ...CONSTRAINT_MARKS])
// 名單判斷用 members（整月新人沒有配額但可以預班）；舊版 est 沒有 members 時退回看配額
const inRoster = computed(() => !!sched.me && !!est.value
  && (est.value.members ? est.value.members.includes(sched.me.id) : sched.me.id in (est.value.quotas ?? {})))
/** 整月新人（獨立排班）：在名單上但沒有配額目標 */
const noQuota = computed(() => inRoster.value && !(sched.me!.id in (est.value?.quotas ?? {})))

const pickDay = ref(0)
async function book(v: string | null) {
  const d = pickDay.value
  if (!d || !pYM.value) return
  if (sched.offline) { toast('目前離線，無法登記'); return }
  // 畫面立即反映並關閉選單，伺服器在背景儲存；被拒絕時格子回到原值並提示
  const m = pM.value
  pickDay.value = 0
  try {
    const r = await setMyPrebook(pYM.value, [{ day: d, v }])
    if (!r.ok) toast(r.error ?? '登記失敗')
    else if (r.rejected.length) toast(`未登記：${r.rejected.map(x => x.reason).join('、')}`)
    else toast(v ? `✓ ${m}/${d} 已登記 ${v}` : `✓ ${m}/${d} 已清除`)
  } catch (e) {
    toast(e instanceof ApiError && e.code === 'OFFLINE' ? '目前離線，無法登記' : `登記失敗：${(e as Error).message}`)
  }
}

// ── 員工換班（ADR-016）─────────────────────────────────────────────
const todayStr = `${ym(today.getFullYear(), today.getMonth() + 1)}${String(today.getDate()).padStart(2, '0')}`
const inbox = ref<InstanceType<typeof SwapInbox> | null>(null)
const swapSheet = ref<{ ym: string; mode: 'published' | 'open'; day: number } | null>(null)
const plainName = (n: string) => n.replace(/^[A-Z]/, '').trim()
const idOfRow = (n: string) => people.value.find(p => p.name === plainName(n))?.id ?? ''
/** 已發布月份可換：我在班表中、當天還沒過、月份不在排班中 */
function canSwapDay(d: number) {
  if (!sched.me || !myRow.value || sched.offline) return false
  const st = doc<EstDoc>(`est:${sYM.value}`)?.status
  return (!st || st === 'published') && `${sYM.value}${String(d).padStart(2, '0')}` >= todayStr
}
const swapPeople = computed(() => {
  const sh = swapSheet.value
  if (!sh || !sched.me) return []
  const ids = sh.mode === 'published' ? rows.value.map(r => idOfRow(r.name)) : Object.keys(est.value?.quotas ?? {})
  return ids.filter(id => id && id !== sched.me!.id).map(id => ({ id, name: nameOf(id) }))
})
const swapCode = (id: string, d: number) => {
  if (swapSheet.value?.mode === 'open') { const c = cellOf(id, d); return c?.src === 'sys' ? c.v ?? '' : '' }
  return rows.value.find(r => idOfRow(r.name) === id)?.days[d - 1] ?? ''
}
function swapDone() {
  swapSheet.value = null
  pickDay.value = 0
  void inbox.value?.load()
}

// ── 通知 ─────────────────────────────────────────────────────────
const notices = computed(() => [...(doc<NoticeItem[]>('notices') ?? [])].filter(n => n.personId === sched.me?.id).reverse())
const unread = computed(() => notices.value.filter(n => !n.read))
const showNotices = ref(false)
async function closeNotices() {
  showNotices.value = false
  try { await markNoticesRead(unread.value.map(n => n.id)) } catch { /* 離線時下次再標記 */ }
}

usePullRefresh(async () => {
  await Promise.all([loadSchedule(true), syncSchedDocs(), inbox.value?.load(), loadMyColors()])
  return sched.offline ? '目前離線，顯示手機裡的資料' : sError.value || sched.error || '已更新：班表與預班'
})

const fmtTime = (iso: string) => { const d = new Date(iso); return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}` }
</script>

<template>
  <div class="accent-blue pad-tabbar">
    <PageHeader title="班表">
      <template #right>
        <button v-if="sched.me" class="relative w-9 h-9 text-lg" aria-label="通知" @click="showNotices = true">
          🔔<span v-if="unread.length" class="absolute top-0.5 right-0 min-w-4 h-4 px-1 rounded-full bg-danger text-white text-[10px] leading-4 font-bold">{{ unread.length }}</span>
        </button>
      </template>
      <div class="px-4 pb-2">
        <div class="grid gap-1 rounded-xl bg-sunken p-1 text-sm font-bold" :class="isStaff() ? 'grid-cols-5' : 'grid-cols-4'">
          <button v-for="t in (isStaff() ? ['mine', 'all', 'pre', 'cny', 'staff'] as const : ['mine', 'all', 'pre', 'cny'] as const)" :key="t" @click="tab = t"
            class="h-9 rounded-lg" :class="tab === t ? 'bg-surface text-accent shadow-sm' : 'text-muted'">
            {{ { mine: '我的班', all: '全部班表', pre: '預班', cny: '過年', staff: '排班' }[t] }}
          </button>
        </div>
      </div>
    </PageHeader>

    <section v-if="denied" class="py-3">
      <p class="mx-4 p-4 rounded-2xl bg-surface border border-hairline text-sm text-fg-secondary">
        你（HIS {{ session.user?.his }}）不在排班名單中或尚未分配排班群組，無法查看班表，請洽排班者。
      </p>
    </section>

    <!-- ── 我的班 ── -->
    <section v-else-if="tab === 'mine'" class="py-3">
      <ScheduleCalendar v-if="sched.me && myGroup()" :key="session.generation" />
      <div class="flex items-center justify-between px-4 mb-3">
        <button @click="moveS(-1)" class="w-10 h-10 rounded-xl bg-surface border border-hairline text-lg">‹</button>
        <span class="font-bold">{{ sy }} 年 {{ sm }} 月</span>
        <button @click="moveS(1)" class="w-10 h-10 rounded-xl bg-surface border border-hairline text-lg">›</button>
      </div>
      <SwapInbox v-if="sched.me" ref="inbox" :me="sched.me.id" :name-of="nameOf" @changed="loadSchedule(true); syncSchedDocs()" />
      <p v-if="sLoading" class="py-12 text-center text-sm text-muted">載入中…</p>
      <p v-else-if="sError" class="py-12 text-center text-sm text-danger">{{ sError }}</p>
      <p v-else-if="!rows.length" class="cat-empty py-12 text-center text-sm text-muted">此月尚無已發布的班表</p>
      <p v-else-if="!myRow" class="mx-4 p-4 rounded-2xl bg-surface border border-hairline text-sm text-fg-secondary">此月班表沒有你的班（{{ myName }}）</p>
      <template v-else>
        <SheetVersion :version="sVersion" :status="sStatus" />
        <div class="grid grid-cols-7 gap-1 px-3">
          <div v-for="w in DOW" :key="w" class="text-center text-xs text-muted py-1">{{ w }}</div>
          <div v-for="n in new Date(sy, sm - 1, 1).getDay()" :key="`b${n}`" />
          <button v-for="d in sDays" :key="d" :disabled="!canSwapDay(d)" @click="swapSheet = { ym: sYM, mode: 'published', day: d }"
            class="aspect-square rounded-xl border flex flex-col items-center justify-center disabled:opacity-100"
            :class="[isToday(sy, sm, d) ? 'border-accent border-2' : 'border-hairline', hasColor(effective(sy, sm, d, myRow.days[d - 1])) ? '' : 'bg-surface']"
            :style="codeStyle(effective(sy, sm, d, myRow.days[d - 1]))">
            <span class="text-xs whitespace-nowrap" :class="hasColor(effective(sy, sm, d, myRow.days[d - 1])) ? 'opacity-80' : dowClass(sy, sm, d)">{{ d }}<span v-if="markOf(sy, sm, d)"
              class="ml-0.5 text-[10px] font-bold" :class="hasColor(effective(sy, sm, d, myRow.days[d - 1])) && markOf(sy, sm, d)!.red ? 'px-0.5 rounded bg-danger text-white' : ''">{{ markOf(sy, sm, d)!.label }}</span></span>
            <span class="mt-0.5 text-base font-bold leading-tight text-center">
              {{ effective(sy, sm, d, myRow.days[d - 1]) || '·' }}
            </span>
          </button>
        </div>
        <p v-if="sched.me && (!sStatus || sStatus === 'published')" class="px-4 mt-2 text-xs text-muted">點日期可以找同事換班（同日互換、跨日、代班，可一次選多天）</p>
        <div v-if="myStats" class="mx-4 mt-4 p-4 rounded-2xl bg-surface border border-hairline text-sm">
          <div class="flex flex-wrap gap-x-4 gap-y-1">
            <span v-for="(n, c) in myStats.counts" :key="c"><b>{{ c }}</b> {{ n }}</span>
          </div>
          <div class="mt-1 text-muted">總時數 {{ myStats.hours }} 小時</div>
        </div>
      </template>
      <!-- 假勤統計（ADR-027） -->
      <LeaveStats v-if="sched.me" :ym="sYM" />
    </section>

    <!-- ── 全部班表 ── -->
    <section v-else-if="tab === 'all'" class="py-3">
      <div class="flex items-center justify-between px-4 mb-3">
        <button @click="moveS(-1)" class="w-10 h-10 rounded-xl bg-surface border border-hairline text-lg">‹</button>
        <span class="font-bold">{{ sy }} 年 {{ sm }} 月</span>
        <button @click="moveS(1)" class="w-10 h-10 rounded-xl bg-surface border border-hairline text-lg">›</button>
      </div>
      <p v-if="sLoading" class="py-12 text-center text-sm text-muted">載入中…</p>
      <p v-else-if="!rows.length" class="cat-empty py-12 text-center text-sm text-muted">此月尚無已發布的班表</p>
      <SheetVersion v-if="!sLoading && rows.length" :version="sVersion" :status="sStatus" />
      <div v-if="!sLoading && rows.length" ref="tableBox" class="overflow-x-auto">
        <table class="text-sm border-separate border-spacing-0 min-w-max">
          <thead>
            <tr>
              <th class="sticky left-0 z-10 bg-sunken px-3 py-2 text-left text-xs text-muted">姓名</th>
              <th v-for="d in sDays" :key="d" class="w-9 py-1 text-center text-xs" :class="[dowClass(sy, sm, d), isToday(sy, sm, d) ? 'bg-accent/15 rounded-t-lg' : '']">
                <div class="font-bold">{{ d }}</div>
                <div>{{ DOW[new Date(sy, sm - 1, d).getDay()] }}</div>
              </th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="r in sortedRows" :key="r.name" class="border-t border-hairline" :class="isMine(r.name) ? 'bg-accent/10' : ''">
              <td class="sticky left-0 z-10 p-0 font-bold whitespace-nowrap"
                :class="markedRow === r.name ? 'bg-accent text-white' : isMine(r.name) ? 'bg-sunken text-accent shadow-[inset_3px_0_0_var(--color-accent)]' : 'bg-sunken text-fg'">
                <button class="w-full h-10 px-3 text-left" :aria-pressed="markedRow === r.name" @click="toggleRow(r.name)">{{ r.name }}</button>
              </td>
              <td v-for="(c, i) in r.days.slice(0, sDays)" :key="i" class="p-0.5 text-center text-sm font-bold"
                :class="markedRow === r.name ? 'bg-accent/30 shadow-[inset_0_2px_0_var(--color-accent),inset_0_-2px_0_var(--color-accent)]' : ''">
                <div class="min-w-8 h-9 rounded-xl border flex items-center justify-center"
                  :class="[isToday(sy, sm, i + 1) ? 'border-accent border-2' : 'border-hairline', hasColor(c) ? '' : 'bg-surface']" :style="codeStyle(c)">
                  <template v-if="c">{{ c }}</template>
                  <span v-else class="text-muted">·</span>
                </div>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>

    <CnyRota v-else-if="tab === 'cny'" />
    <ScheduleStaff v-else-if="tab === 'staff'" />

    <!-- ── 預班 ── -->
    <section v-else class="py-3">
      <a :href="HOSPITAL_LEAVE_URL" target="_blank" rel="noopener"
        class="mx-4 mb-3 flex items-center gap-3 p-3 rounded-2xl bg-surface border border-hairline active:bg-raised">
        <span class="text-xl">📅</span>
        <span class="flex-1 min-w-0">
          <span class="block text-sm font-bold text-fg">醫院公告休假</span>
          <span class="block text-xs text-muted">國定假日／院定休假（休假日仍須排值班）・需院內網路</span>
        </span>
        <span class="text-muted">↗</span>
      </a>
      <p v-if="!sched.loaded || (sched.syncing && !openYms.length)" class="py-12 text-center text-sm text-muted">載入中…</p>
      <p v-else-if="!sched.me" class="mx-4 p-4 rounded-2xl bg-surface border border-hairline text-sm text-fg-secondary">
        你（HIS {{ session.user?.his }}）不在排班名單中，無法登記預班，請洽排班者。
      </p>
      <p v-else-if="!openYms.length" class="cat-empty py-12 text-center text-sm text-muted">目前沒有開放預班的月份</p>
      <template v-else>
        <div class="flex items-center justify-between px-4 mb-2">
          <button @click="pYM = openYms[pIdx - 1]" :disabled="pIdx <= 0" class="w-10 h-10 rounded-xl bg-surface border border-hairline text-lg disabled:opacity-30">‹</button>
          <div class="text-center">
            <div class="font-bold">{{ pY }} 年 {{ pM }} 月預班</div>
            <div v-if="far" class="text-xs font-bold text-accent">● 遠期：只能登記休假</div>
            <div v-else class="text-xs font-bold text-success">● 開放中</div>
          </div>
          <button @click="pYM = openYms[pIdx + 1]" :disabled="pIdx >= openYms.length - 1" class="w-10 h-10 rounded-xl bg-surface border border-hairline text-lg disabled:opacity-30">›</button>
        </div>

        <div v-if="!inRoster" class="mx-4 mb-2 p-3 rounded-xl bg-surface border border-hairline text-sm text-fg-secondary">你不在這個月份的排班名單中，只能查看。</div>
        <div v-else-if="est" class="mx-4 mb-3 p-3 rounded-2xl bg-surface border border-hairline text-sm">
          <div v-if="noQuota" class="text-xs text-muted">新人獨立排班：本月沒有配額目標，休假與預班照常登記。</div>
          <div v-else class="text-xs text-muted mb-1">我的預估配額（排班前可能變動）</div>
          <div v-if="!noQuota" class="flex flex-wrap gap-x-4 gap-y-1">
            <span v-for="it in est.items" :key="it.id"><b>{{ it.name }}</b> {{ est.quotas[sched.me.id]?.[it.id] ?? 0 }}</span>
          </div>
          <div class="mt-1 text-xs text-muted">已登記休假 {{ myOffBooked }} 天<template v-if="myAutoOff">（含週日／國定假日自動補休 {{ myAutoOff }} 天）</template></div>
        </div>

        <p v-if="far" class="px-4 mb-2 text-xs text-muted">這個月份還沒預填週末輪序與 8-4，進入近期（前 3 個月）時才會預填；預填若排到你登記的日子，會改掉並通知你。</p>
        <p class="px-4 mb-2 text-xs text-muted">點日期登記；灰底🔒＝系統預填（8-4、國定假日、週末輪序、春節），灰底 OFF＝週日／國定假日自動補休（可改公假）。每格下方為「已休／可休」。</p>
        <div class="grid grid-cols-7 gap-1 px-3">
          <div v-for="w in DOW" :key="w" class="text-center text-xs text-muted py-1">{{ w }}</div>
          <div v-for="n in new Date(pY, pM - 1, 1).getDay()" :key="`p${n}`" />
          <button v-for="d in pDays" :key="d" @click="pickDay = d"
            class="relative aspect-square rounded-xl border flex flex-col items-center justify-center"
            :class="isLocked(d) || isAuto(d) ? 'bg-raised border-hairline' : myCell(d)?.v ? 'bg-accent/15 border-accent/40' : 'bg-surface border-hairline'">
            <span class="text-xs whitespace-nowrap" :class="dowClass(pY, pM, d)">{{ d }}<span v-if="markOf(pY, pM, d)" class="ml-0.5 text-[10px] font-bold">{{ markOf(pY, pM, d)!.label }}</span></span>
            <span class="text-xs font-bold leading-tight" :class="(CONSTRAINT_MARKS as readonly string[]).includes(myCell(d)?.v ?? '') ? 'text-danger' : isAuto(d) ? 'text-muted' : 'text-accent'">
              {{ myCell(d)?.v ?? '' }}<span v-if="isLocked(d)">🔒</span>
            </span>
            <span class="text-[10px] leading-none mt-0.5" :class="est && offCount(d) >= (est.offSlots[d - 1] ?? 0) ? 'text-danger font-bold' : 'text-muted'">
              {{ offCount(d) }}/{{ est?.offSlots[d - 1] ?? '-' }}
            </span>
          </button>
        </div>
      </template>
    </section>

    <!-- 預班底部選單 -->
    <Teleport to="body">
      <div v-if="pickDay" class="fixed inset-0 z-50 flex flex-col justify-end">
        <div class="absolute inset-0 bg-black/50" @click="pickDay = 0" />
        <div class="relative bg-surface rounded-t-3xl px-5 pt-5 space-y-4 max-h-[85vh] overflow-y-auto" :style="{ paddingBottom: 'calc(var(--safe-b) + 1.25rem)' }">
          <div class="flex items-center justify-between">
            <p class="font-bold">{{ pM }} 月 {{ pickDay }} 日（{{ DOW[new Date(pY, pM - 1, pickDay).getDay()] }}）
              <span v-if="holidays.days[dateStr(pYM, pickDay)]" class="text-danger text-sm">{{ holidays.days[dateStr(pYM, pickDay)] }}</span>
            </p>
            <span class="text-sm" :class="est && offCount(pickDay) >= (est.offSlots[pickDay - 1] ?? 0) ? 'text-danger font-bold' : 'text-muted'">
              已休 {{ offCount(pickDay) }}／可休 {{ est?.offSlots[pickDay - 1] ?? '-' }}
            </span>
          </div>

          <template v-if="inRoster">
            <template v-if="isAuto(pickDay)">
              <p class="text-sm text-fg-secondary">週日／國定假日自動補休：OFF。要公出的話可以改成公假。</p>
              <button :disabled="sched.offline" @click="book('公假')"
                class="w-full h-11 rounded-xl border border-hairline font-bold disabled:opacity-40" :style="codeStyle('公假')">改成公假</button>
            </template>
            <template v-else-if="isLocked(pickDay)">
              <p class="text-sm text-fg-secondary">🔒 系統預填：{{ myCell(pickDay)?.v }}（由輪序決定，不能直接改，可以找同事代班或互換）</p>
              <button :disabled="sched.offline" @click="swapSheet = { ym: pYM, mode: 'open', day: pickDay }"
                class="w-full h-11 rounded-xl bg-accent text-white font-bold disabled:opacity-40">找人代班／互換</button>
            </template>
            <template v-else>
              <p v-if="sched.offline" class="text-sm text-warning font-bold">目前離線，無法登記</p>
              <div class="flex flex-wrap gap-2">
                <button v-for="c in bookCodes" :key="c" @click="book(c)" :disabled="sched.offline"
                  class="h-11 px-4 rounded-xl border text-sm font-bold disabled:opacity-30"
                  :class="myCell(pickDay)?.v === c ? 'ring-2 ring-accent' : 'border-hairline'" :style="codeStyle(c)">{{ c }}</button>
                <button @click="book(null)" :disabled="sched.offline || !myCell(pickDay)?.v" class="h-11 px-4 rounded-xl border border-hairline text-sm text-muted disabled:opacity-30">清除</button>
              </div>
            </template>
          </template>

          <div>
            <p class="text-xs font-bold text-muted mb-1.5">當天預班（{{ dayEntries(pickDay).length }}）</p>
            <p v-if="!dayEntries(pickDay).length" class="text-sm text-muted">還沒有人登記</p>
            <div class="flex flex-wrap gap-1.5">
              <span v-for="e in dayEntries(pickDay)" :key="e.id" class="px-2 py-1 rounded-lg text-xs bg-sunken border border-hairline"
                :class="e.id === sched.me?.id ? 'border-accent' : ''">
                {{ e.name }} <b :style="codeStyle(e.v)" class="px-1 rounded">{{ e.v }}</b><span v-if="e.sys">🔒</span>
              </span>
            </div>
          </div>
          <button @click="pickDay = 0" class="w-full h-12 rounded-xl bg-sunken text-fg font-bold">關閉</button>
        </div>
      </div>

      <SwapCreate v-if="swapSheet && sched.me" :ym="swapSheet.ym" :mode="swapSheet.mode" :me="sched.me.id" :day="swapSheet.day"
        :people="swapPeople" :code="swapCode" :code-style="codeStyle" :today="todayStr" @close="swapSheet = null" @done="swapDone" />

      <!-- 通知 -->
      <div v-if="showNotices" class="fixed inset-0 z-50 flex flex-col justify-end">
        <div class="absolute inset-0 bg-black/50" @click="closeNotices" />
        <div class="relative bg-surface rounded-t-3xl px-5 pt-5 space-y-2 max-h-[80vh] overflow-y-auto" :style="{ paddingBottom: 'calc(var(--safe-b) + 1.25rem)' }">
          <p class="font-bold">排班通知</p>
          <p v-if="!notices.length" class="py-6 text-center text-sm text-muted">沒有通知</p>
          <div v-for="n in notices" :key="n.id" class="p-3 rounded-xl text-sm" :class="n.read ? 'text-muted' : 'bg-accent/10 text-fg'">
            {{ n.text }}<div class="text-xs text-muted mt-0.5">{{ fmtTime(n.at) }}</div>
          </div>
          <button @click="closeNotices" class="w-full h-12 rounded-xl bg-sunken text-fg font-bold">關閉</button>
        </div>
      </div>
    </Teleport>
  </div>
</template>
