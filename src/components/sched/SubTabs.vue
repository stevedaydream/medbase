<script setup lang="ts" generic="K extends string">
/**
 * 排班表分頁內的子標籤（膠囊樣式、字比上方主標籤小，用來區分層級）。
 * 預設插槽放在標籤後面，例如年度切換。
 */
defineProps<{ tabs: readonly { key: K; label: string }[] }>();
const model = defineModel<K>({ required: true });
</script>

<template>
  <div class="flex items-center gap-1 px-5 py-2 shrink-0 text-xs" role="tablist">
    <button v-for="t in tabs" :key="t.key" type="button" role="tab" :aria-selected="model === t.key" @click="model = t.key"
      class="px-3 py-1 rounded-full cursor-pointer transition-colors"
      :class="model === t.key ? 'bg-accent/10 text-accent font-semibold' : 'text-muted hover:bg-elevated hover:text-fg-secondary'">{{ t.label }}</button>
    <slot />
  </div>
</template>
