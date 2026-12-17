<script setup lang="ts">
import { ref, computed } from 'vue'
import { useRouter } from 'vue-router'
import PageHeader from '../components/PageHeader.vue'
import BottomSearch from '../components/BottomSearch.vue'
import DutyCard from '../components/DutyCard.vue'
import { data, pullRefresh } from '../lib/data'
import { usePullRefresh } from '../lib/pull'
import { recentList } from '../lib/records'
import UiIcon from '@shared/UiIcon.vue'
import { useNow, matchTerms, copy, telHref } from '../lib/ui'
import { session } from '../lib/session'
import { sched, doc } from '../lib/sched'
import type { NoticeItem } from '@shared/sched/types'
import { parseSpec } from '@shared/emergency/types'
import { parseHbSpec, SECTION_LABELS } from '@shared/handbook/types'
import { FORMULAS } from '@shared/handbook/formulas'
import { can, routeAllowed } from '../lib/access'

/** 首頁：全域搜尋＋今日值班＋最近查看（ADR-013） */
const router = useRouter()
const now = useNow()
const q = ref('')
// 最近查看只留目前有權限的（ADR-026）
const recent = recentList().filter(r => routeAllowed(r.to.split('?')[0]))

interface Hit { type: string; title: string; sub: string; to?: string; copyText?: string; copyLabel?: string }

const index = computed<Hit[]>(() => {
  const t = data.tables
  return [
    { type: '工具', title: 'Markdown 文件', sub: '.md 編輯器 閱讀模式 另存 匯出 PDF', to: '/markdown' },
    ...t.prescriptions.map(r => ({ type: '處方', title: r.name, sub: [r.category, r.indication].filter(Boolean).join(' · '), to: `/sets/prescriptions/${r.uid}` })),
    ...t.surgery.map(r => ({ type: '手術', title: r.name, sub: [r.category, r.indication].filter(Boolean).join(' · '), to: `/sets/surgery/${r.uid}` })),
    ...t.disease.map(r => ({ type: '疾病', title: r.name, sub: [r.icd10, r.category].filter(Boolean).join(' · '), to: `/sets/disease/${r.uid}` })),
    ...t.examination.map(r => ({ type: '檢查', title: r.name, sub: [r.his_code, r.category].filter(Boolean).join(' · '), to: `/sets/examination/${r.uid}` })),
    ...t.sets.map(r => ({ type: '套組', title: r.name, sub: [r.physician_name, r.surgery_type].filter(Boolean).join(' · '), to: `/sets/sets/${r.uid}` })),
    ...t.items.map(r => ({ type: '自費', title: r.name_zh || r.name_en || r.hospital_code, sub: [r.hospital_code, r.purpose, r.price ? `$${Number(r.price).toLocaleString()}` : ''].filter(Boolean).join(' · '), to: `/items?q=${encodeURIComponent(r.hospital_code)}`, copyText: r.hospital_code, copyLabel: '院內碼' })),
    ...t.physicians.map(r => ({ type: '人員', title: r.name, sub: [r.department, r.title, r.ext ? `分機 ${r.ext}` : '', r.his_account ? `HIS ${r.his_account}` : ''].filter(Boolean).join(' · '), to: `/contacts?q=${encodeURIComponent(r.name)}`, copyText: r.ext, copyLabel: '分機' })),
    ...t.contacts.map(r => ({ type: '分機', title: r.label, sub: [r.category, r.ext ? `分機 ${r.ext}` : '', r.notes].filter(Boolean).join(' · '), to: `/contacts?q=${encodeURIComponent(r.label)}`, copyText: r.ext, copyLabel: '分機' })),
    ...t.shiftMemos.map(r => ({ type: '備忘', title: r.title, sub: r.category, to: `/memos/${r.uid}` })),
    ...t.emergency.flatMap(r => {
      const s = parseSpec(r.spec)
      return s && s.status !== 'draft' ? [{ type: '數值', title: r.name, sub: [s.category, ...s.keywords].join(' · '), to: `/emergency?c=${r.uid}` }] : []
    }),
    ...t.handbook.flatMap(r => {
      const s = parseHbSpec(r.spec)
      return s && s.status !== 'draft' ? [{ type: '手冊', title: r.name, sub: [SECTION_LABELS[s.section], s.category, ...s.keywords].join(' · '), to: s.section === 'oncall' ? `/care/s/${r.uid}` : `/handbook?tab=${s.section}&e=${r.uid}` }] : []
    }),
    ...(can('care') ? FORMULAS.map(f => ({ type: '公式', title: f.name, sub: f.formula, to: `/tool/${f.id}` })) : []),
  ]
})

const results = computed(() => {
  if (!q.value.trim()) return []
  return index.value.filter(h => matchTerms(`${h.type} ${h.title} ${h.sub}`, q.value)).slice(0, 80)
})

const empty = computed(() => data.loaded && Object.values(data.tables).every(t => !t.length))
const unreadSched = computed(() => (doc<NoticeItem[]>('notices') ?? []).filter(n => n.personId === sched.me?.id && !n.read).length)

usePullRefresh(() => pullRefresh(['npDuty', 'physicians']))

// 搜尋提示只列有權限的內容（ADR-026）
const placeholder = computed(() => {
  const parts = [
    can('sets') && '處方、套組', can('items') && '自費品項', can('contacts') && '人員、分機',
    can('memos') && '備忘錄', can('care') && '處置、公式',
  ].filter(Boolean)
  return parts.length ? `搜尋${parts.join('、')}…` : '搜尋…'
})
</script>

<template>
  <div class="pad-search">
    <PageHeader title="MedBase" class="!bg-sunken !border-0">
      <template #title>
        <span class="flex items-center gap-2 text-xl"><UiIcon name="care" class="size-8 p-1 bg-accent text-white rounded-lg" />MedBase</span>
      </template>
      <template #right>
        <span class="text-xs text-muted truncate max-w-[42%]">{{ session.user?.name }} · {{ now.toLocaleDateString('zh-TW', { month:'numeric', day:'numeric', weekday:'short' }) }}</span>
      </template>
    </PageHeader>

    <div v-if="!q.trim()" class="p-4 space-y-4">
      <p v-if="empty && data.refreshing" class="text-sm text-muted">第一次使用，正在下載資料…</p>
      <p v-else-if="empty && data.offline" class="cat-empty text-sm text-warning">目前離線，這支手機還沒有資料</p>
      <RouterLink v-if="can('care')" to="/care" class="flex items-center gap-4 px-4 py-3 rounded-xl bg-danger/5 border border-danger/25 text-danger">
        <UiIcon name="care" class="size-7" />
        <span class="font-bold text-lg">處置及臨床工具<span class="block text-sm font-normal">症狀、數值、藥物、工具</span></span>
        <span class="ml-auto text-xl">›</span>
      </RouterLink>
      <RouterLink v-if="unreadSched" to="/schedule" class="flex items-center gap-3 px-4 py-3 rounded-xl bg-accent/10 font-bold text-accent">
        <UiIcon name="calendar" />{{ unreadSched }} 則未讀排班通知<span class="ml-auto">›</span>
      </RouterLink>
      <DutyCard v-if="can('npDuty')" />
      <section v-if="recent.length">
        <p class="text-lg font-bold mb-2">最近查看</p>
        <div class="divide-y divide-hairline">
          <RouterLink v-for="r in recent" :key="r.to" :to="r.to" class="flex items-center gap-2 px-4 py-3">
            <span class="text-sm font-bold text-accent w-14">{{ r.type }}</span>
            <span class="flex-1 min-w-0 truncate text-fg">{{ r.title }}</span>
            <span class="text-muted">›</span>
          </RouterLink>
        </div>
      </section>
    </div>

    <div v-else class="p-4">
      <p v-if="!results.length" class="cat-empty py-12 text-center text-sm text-muted">找不到「{{ q }}」</p>
      <div v-else class="divide-y divide-hairline">
        <div v-for="(h, i) in results" :key="i" class="flex items-center gap-2 px-4 py-3">
          <button @click="h.to && router.push(h.to)" class="flex-1 min-w-0 flex items-center gap-2 text-left">
            <span class="shrink-0 w-8 text-xs font-bold text-accent">{{ h.type }}</span>
            <span class="min-w-0">
              <span class="block font-bold text-fg truncate">{{ h.title }}</span>
              <span v-if="h.sub" class="block text-xs text-muted truncate">{{ h.sub }}</span>
            </span>
          </button>
          <a v-if="h.copyLabel === '分機' && telHref(h.copyText)" :href="telHref(h.copyText)" class="shrink-0 h-9 px-3 flex items-center rounded-lg bg-sunken text-xs font-bold text-fg-secondary">📞 撥號</a>
          <button v-else-if="h.copyText" @click="copy(h.copyText!, h.copyLabel)" class="shrink-0 h-9 px-3 rounded-lg bg-sunken text-xs font-bold text-fg-secondary">複製{{ h.copyLabel }}</button>
        </div>
      </div>
    </div>

    <BottomSearch v-model="q" :placeholder="placeholder" />
  </div>
</template>
