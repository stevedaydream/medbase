<script setup lang="ts">
import { androidUpdate, androidUpdateUrl, androidVersion, snoozeUpdate } from '../lib/androidUpdate'
</script>

<template>
  <div v-if="androidUpdate" data-no-pull class="fixed inset-0 z-[95] flex items-end justify-center bg-black/40 p-4" :style="{ paddingBottom: 'calc(var(--safe-b) + 1rem)' }" @click.self="snoozeUpdate">
    <section role="dialog" aria-modal="true" aria-labelledby="android-update-title"
      class="w-full max-w-sm rounded-2xl border border-hairline bg-surface p-5 shadow-xl space-y-3">
      <h2 id="android-update-title" class="text-lg font-bold text-fg">有新版 MedBase {{ androidUpdate.version }}</h2>
      <p class="text-sm text-fg-secondary">
        目前版本：{{ androidVersion || '1.0.2 或更早' }}
        <template v-if="androidUpdate.notes"><br />{{ androidUpdate.notes }}</template>
      </p>
      <p class="text-sm text-fg-secondary">會用瀏覽器下載，完成後點開檔案安裝。登入狀態和小工具都會保留。</p>
      <a :href="androidUpdateUrl" @click="snoozeUpdate"
        class="flex h-12 items-center justify-center rounded-xl bg-accent font-bold text-white">下載更新</a>
      <button type="button" class="h-11 w-full text-sm font-bold text-muted" @click="snoozeUpdate">稍後再說</button>
    </section>
  </div>
</template>
