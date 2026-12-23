<script setup lang="ts">
import { computed } from 'vue'
import type { MonthStatus } from '@shared/sched/types'

/** 目前顯示的是哪一次發布的班表；月份退回重排時提醒內容還不是定案 */
const props = defineProps<{ version: string; status?: MonthStatus }>()
const at = computed(() => {
  const d = new Date(props.version)
  if (!props.version || isNaN(d.getTime())) return ''
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()} ${p(d.getHours())}:${p(d.getMinutes())}`
})
const pending = computed(() => props.status === 'scheduling' ? '本月重新排班中'
  : props.status === 'open' ? '本月開放預班中' : '')
</script>

<template>
  <div class="px-4 mb-3 text-xs">
    <p v-if="pending" role="status" class="mb-1.5 px-3 py-2 rounded-xl border border-warning/60 bg-warning/10 text-sm text-fg">
      <b class="text-warning">{{ pending }}</b>：以下是上次發布的班表，還可能變動，以重新發布為準。
    </p>
    <p v-if="at" class="text-muted">目前發布版本：{{ at }}</p>
  </div>
</template>
