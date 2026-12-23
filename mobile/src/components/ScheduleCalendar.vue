<script setup lang="ts">
import { computed, ref } from 'vue'
import { scheduleCalendarApi } from '../lib/api'
import { copy } from '../lib/ui'

const expanded = ref(false)
const active = ref<boolean | null>(null)
const key = ref('')
const busy = ref(false)
const error = ref('')
const url = computed(() => key.value ? `${location.origin}/api/schedule-calendar.ics?key=${key.value}` : '')
const calendarUrl = computed(() => url.value.replace(/^https?:\/\//, 'webcal://'))

async function update(action: 'status' | 'create' | 'revoke') {
  if (busy.value) return
  if (action === 'create' && active.value && !window.confirm('產生新連結後，已訂閱的舊連結會失效。要繼續嗎？')) return
  if (action === 'revoke' && !window.confirm('停用後，iPhone 將無法再透過此連結更新班表。要停用嗎？')) return
  busy.value = true
  error.value = ''
  try {
    const result = await scheduleCalendarApi(action)
    active.value = result.active
    if (action !== 'status' || !result.active) key.value = result.key ?? ''
  } catch (e) {
    error.value = (e as Error).message
  } finally {
    busy.value = false
  }
}

function toggle() {
  expanded.value = !expanded.value
  if (expanded.value && active.value === null) void update('status')
}
</script>

<template>
  <section class="mx-4 mb-3 overflow-hidden rounded-2xl border border-hairline bg-surface">
    <button type="button" class="flex min-h-12 w-full items-center gap-3 p-3 text-left" :aria-expanded="expanded" @click="toggle">
      <span class="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-accent/10 text-accent" aria-hidden="true">
        <svg viewBox="0 0 24 24" class="h-5 w-5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round">
          <rect x="4" y="6" width="16" height="14" rx="3" /><path d="M4 11h16M8 4v4m8-4v4" /><circle cx="12" cy="15.5" r="1" fill="currentColor" />
        </svg>
      </span>
      <span class="flex-1 text-sm font-bold text-fg">我的班表行事曆</span>
      <span class="text-muted" aria-hidden="true">{{ expanded ? '⌃' : '⌄' }}</span>
    </button>
    <div v-if="expanded" class="space-y-3 border-t border-hairline p-3 text-sm" :aria-busy="busy">
      <p class="text-fg-secondary">用 iPhone 訂閱後，已發布的班別會隨行事曆重新整理。長按主畫面，加入「行事曆」小工具即可查看近期班別。</p>
      <p v-if="error" class="text-danger" role="alert">{{ error }}</p>
      <p v-if="busy" class="text-muted" role="status">處理中…</p>
      <button v-if="active === null && !busy" type="button" class="text-accent" @click="update('status')">重新載入</button>
      <template v-if="active !== null">
        <p v-if="active" class="text-xs text-muted">訂閱已啟用。連結只供本人使用，請勿轉傳。</p>
        <div class="flex flex-wrap gap-2">
          <template v-if="url">
            <a :href="calendarUrl" class="rounded-xl bg-accent px-3 py-2 font-bold text-white">在 iPhone 訂閱</a>
            <button type="button" class="rounded-xl border border-hairline px-3 py-2 text-accent" @click="copy(url, '訂閱連結', true)">複製連結</button>
          </template>
          <button v-else type="button" :disabled="busy" class="rounded-xl bg-accent px-3 py-2 font-bold text-white disabled:opacity-50" @click="update('create')">
            {{ active ? '重新產生連結' : '建立訂閱連結' }}
          </button>
          <button v-if="active" type="button" :disabled="busy" class="rounded-xl border border-hairline px-3 py-2 text-danger disabled:opacity-50" @click="update('revoke')">停用訂閱</button>
        </div>
      </template>
      <p v-if="url" class="text-xs text-muted">若連結無法直接開啟，請複製連結到「行事曆 → 行事曆 → 新增訂閱行事曆」。</p>
    </div>
  </section>
</template>
