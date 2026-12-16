<script setup lang="ts">
import UiIcon from '@shared/UiIcon.vue'
import { computed } from 'vue'
import { useRoute } from 'vue-router'
import { keyboardOpen } from '../lib/ui'
import { can, canSchedule } from '../lib/access'

// 底部五個分頁（ADR-013）；「更多」用 ⋯，避免和篩選的 ☰ 撞圖示
const TABS = [
  { to: '/',         icon: 'home', label: '首頁',   match: (p: string) => p === '/' },
  { to: '/sets',     icon: 'sets', label: '套組',   match: (p: string) => p.startsWith('/sets') },
  { to: '/contacts', icon: 'user', label: '通訊錄', match: (p: string) => p.startsWith('/contacts') },
  { to: '/schedule', icon: 'calendar', label: '班表',   match: (p: string) => p.startsWith('/schedule') },
  { to: '/more',     icon: 'more',  label: '更多',   match: (p: string) => !['/', '/sets', '/contacts', '/schedule'].some(x => x === '/' ? p === '/' : p.startsWith(x)) },
] as const
// 依身分只顯示有權限的分頁（ADR-026）；班表看排班名單
const SHOW: Record<string, () => boolean> = { '/sets': () => can('sets'), '/contacts': () => can('contacts'), '/schedule': canSchedule }
const tabs = computed(() => TABS.filter(t => SHOW[t.to]?.() ?? true))
const route = useRoute()
</script>

<template>
  <nav v-show="!keyboardOpen"
    class="fixed inset-x-0 bottom-0 z-30 bg-elevated border-t border-hairline flex"
    :style="{ height: 'calc(var(--tabbar-h) + var(--safe-b))', paddingBottom: 'var(--safe-b)' }">
    <RouterLink v-for="t in tabs" :key="t.to" :to="t.to"
      class="flex-1 flex flex-col items-center justify-center gap-0.5 text-xs font-bold"
      :class="t.match(route.path) ? 'text-accent' : 'text-muted'">
      <UiIcon :name="t.icon" class="size-6" />
      {{ t.label }}
    </RouterLink>
  </nav>
</template>
