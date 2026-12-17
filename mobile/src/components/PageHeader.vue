<script setup lang="ts">
import { useRouter } from 'vue-router'
import { catActive, decor, fx, pack, playful } from '../themes/registry'
import { data } from '../lib/data'

/** 頁首：標題、返回（選填）、離線／更新中狀態 */
defineProps<{ title: string; back?: boolean }>()
const router = useRouter()
</script>

<template>
  <header class="sticky top-0 z-20 bg-surface/95 backdrop-blur border-b border-hairline safe-top">
    <div class="flex items-center gap-2 px-4 h-12">
      <button v-if="back" @click="router.back()" class="-ml-2 w-9 h-9 text-xl text-fg-secondary" aria-label="返回">‹</button>
      <h1 class="flex-1 min-w-0 truncate text-base font-bold text-fg"><slot name="title">{{ title }}</slot></h1>
      <span v-if="data.refreshing" class="flex items-center gap-1.5 text-xs text-muted" role="status">
        <component v-if="catActive && fx==='full'" :is="pack?.Mouse" />
        <span v-else-if="!catActive || fx!=='off'" class="spin" aria-hidden="true" />{{ catActive && playful ? '喵～更新中…' : '更新中…' }}
      </span>
      <span v-else-if="data.offline" class="text-xs text-warning font-bold">離線</span>
      <slot name="right" />
    </div>
    <slot />
    <!-- 更新中：頁首底線跑一條主色進度條 -->
    <component v-if="catActive && decor==='full'" :is="pack?.Scene" mode="header"
      :motion="fx" :busy="data.refreshing" :success="data.refreshSucceeded" />
    <span v-if="data.refreshing && !(catActive && decor==='full' && fx==='full')" class="bar" aria-hidden="true" />
  </header>
</template>

<style scoped>
.spin {
  width: 0.875rem;
  height: 0.875rem;
  border-radius: 9999px;
  border: 2px solid color-mix(in srgb, var(--color-accent) 25%, transparent);
  border-top-color: var(--color-accent);
  animation: spin 700ms linear infinite;
}
@keyframes spin { to { transform: rotate(360deg); } }

.bar {
  position: absolute;
  left: 0;
  right: 0;
  bottom: -1px;
  height: 2px;
  overflow: hidden;
}
.bar::before {
  content: '';
  position: absolute;
  inset: 0;
  width: 40%;
  border-radius: 9999px;
  background: linear-gradient(90deg, transparent, var(--color-accent), transparent);
  animation: sweep 1.1s ease-in-out infinite;
}
@keyframes sweep {
  from { transform: translateX(-100%); }
  to   { transform: translateX(250%); }
}

@media (prefers-reduced-motion: reduce) {
  .spin { animation-duration: 1.6s; }
  .bar::before { animation: none; width: 100%; opacity: 0.5; }
}
</style>
