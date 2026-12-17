<script setup lang="ts">
import UiIcon from '@shared/UiIcon.vue'
import { computed, ref } from 'vue'
import { useRoute } from 'vue-router'
import { keyboardOpen } from '../lib/ui'
import { can, canSchedule } from '../lib/access'
import { companion, type Companion } from '../themes/registry'

defineProps<{ showCompanion: boolean }>()
const mascot = ref<Companion>()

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

// 點擊漣漪：按下的位置擴散一圈後消失
const ripples = ref<{ id: number; to: string; x: number; y: number }[]>([])
let rippleId = 0
function ripple(e: PointerEvent, to: string) {
  const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
  const id = ++rippleId
  ripples.value.push({ id, to, x: e.clientX - r.left, y: e.clientY - r.top })
  setTimeout(() => { ripples.value = ripples.value.filter(x => x.id !== id) }, 550)
}
</script>

<template>
  <!-- Expanding Label：選中的分頁長成主色膠囊、文字滑出，其他分頁只留圖示 -->
  <nav v-show="!keyboardOpen"
    class="cat-tabs fixed inset-x-0 bottom-0 z-30 bg-elevated border-t border-hairline flex items-center justify-evenly px-2"
    :style="{ height: 'calc(var(--tabbar-h) + var(--safe-b))', paddingBottom: 'var(--safe-b)', paddingTop: 'var(--companion-h, 0px)' }">
    <component :is="companion" v-if="showCompanion && !keyboardOpen" ref="mascot" />
    <RouterLink v-for="t in tabs" :key="t.to" :to="t.to" :aria-label="t.label"
      class="tab" :class="{ active: t.match(route.path) }"
      @click="mascot?.visit?.($event.currentTarget as HTMLElement)" @pointerdown="ripple($event, t.to)">
      <UiIcon :name="t.icon" class="size-6 shrink-0" />
      <span class="label" aria-hidden="true">{{ t.label }}</span>
      <span v-for="r in ripples.filter(x => x.to === t.to)" :key="r.id" class="ripple" :style="{ left: `${r.x}px`, top: `${r.y}px` }" />
    </RouterLink>
  </nav>
</template>

<style scoped>
.tab {
  position: relative;
  overflow: hidden;
  display: flex;
  align-items: center;
  height: 2.75rem;
  padding: 0 0.75rem;
  border-radius: 9999px;
  color: var(--color-muted);
  font-size: 0.875rem;
  font-weight: 700;
  -webkit-tap-highlight-color: transparent;
  transition: background-color 320ms ease, color 320ms ease, padding 380ms cubic-bezier(0.34, 1.3, 0.5, 1);
}
.tab.active {
  padding: 0 1rem 0 0.875rem;
  background: var(--color-accent);
  color: #fff;
  box-shadow: 0 4px 14px -4px color-mix(in srgb, var(--color-accent) 70%, transparent);
}

/* 文字：未選中時寬度 0；選中時展開並從左邊滑進來 */
.label {
  max-width: 0;
  opacity: 0;
  white-space: nowrap;
  transform: translateX(-0.5rem);
  transition: max-width 380ms cubic-bezier(0.34, 1.3, 0.5, 1), margin 380ms ease, opacity 200ms ease, transform 380ms ease;
}
.tab.active .label {
  max-width: 5rem;
  margin-left: 0.375rem;
  opacity: 1;
  transform: none;
  transition-delay: 0ms, 0ms, 90ms, 60ms;
}

.ripple {
  position: absolute;
  width: 3rem;
  height: 3rem;
  margin: -1.5rem 0 0 -1.5rem;
  border-radius: 9999px;
  border: 2px solid currentColor;
  pointer-events: none;
  animation: tab-ripple 550ms ease-out forwards;
}
@keyframes tab-ripple {
  from { transform: scale(0.2); opacity: 0.6; }
  to   { transform: scale(1.6); opacity: 0; }
}

@media (prefers-reduced-motion: reduce) {
  .tab, .label { transition: none; }
  .ripple { display: none; }
}
</style>
