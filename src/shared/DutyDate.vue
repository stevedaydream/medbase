<script setup lang="ts">
import { addDays, localDateKey } from './duty'

const props = defineProps<{ date: Date }>()
const emit = defineEmits<{ select: [date: string] }>()

function choose(event: Event) {
  const input = event.target as HTMLInputElement
  if (input.value && input.validity.valid) emit('select', input.value)
  else input.value = localDateKey(props.date)
}
</script>

<template>
  <div class="duty-date">
    <button aria-label="前一天" @click="emit('select', localDateKey(addDays(date, -1)))">‹</button>
    <label title="選日期查詢 NP 值班">
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
        <path d="M3 5h18v16H3z M3 10h18 M8 2v6 M16 2v6"/>
      </svg>
      {{ localDateKey(date).replaceAll('-', '/') }}
      <input type="date" aria-label="選日期查詢 NP 值班" :value="localDateKey(date)" @change="choose" />
    </label>
    <button aria-label="後一天" @click="emit('select', localDateKey(addDays(date, 1)))">›</button>
  </div>
</template>

<style scoped>
.duty-date, label { display: flex; align-items: center; justify-content: center; color: var(--color-accent); }
label { position: relative; gap: 5px; font-weight: 600; font-size: 14px; font-variant-numeric: tabular-nums; }
button, label { min-height: 32px; border-radius: 6px; cursor: pointer; }
button { width: 32px; font-size: 21px; }
label:hover, button:hover { background: var(--color-raised); }
label:focus-within { outline: 2px solid currentColor; }
input { position: absolute; inset: 0; width: 100%; height: 100%; opacity: 0; cursor: pointer; margin: 0; padding: 0; }
input::-webkit-calendar-picker-indicator { position: absolute; inset: 0; width: 100%; height: 100%; margin: 0; padding: 0; cursor: pointer; }
@media (pointer: coarse) { button, label { min-height: 44px; } button { width: 44px; } }
</style>
