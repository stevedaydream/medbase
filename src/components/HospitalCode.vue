<script setup lang="ts">
import { ref, onUnmounted } from "vue";

/** 院內碼：點一下複製，按鈕文字暫時變成「✓ 已複製」（1.5 秒後恢復）；複製失敗才發訊息給頁面顯示 toast */
const props = defineProps<{ code: string }>();
const emit = defineEmits<{ message: [message: string] }>();
const copied = ref(false);
let timer: ReturnType<typeof setTimeout> | null = null;
onUnmounted(() => { if (timer) clearTimeout(timer); });

async function copy() {
  const code = props.code;
  try {
    await navigator.clipboard.writeText(code);
    copied.value = true;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => { copied.value = false; }, 1500);
  } catch {
    emit("message", "複製失敗，請手動選取院內碼 " + code);
  }
}
</script>

<template>
  <button type="button" :title="`複製院內碼 ${code}`" @click.stop.prevent="copy"
    class="cursor-pointer select-all font-mono text-sm font-semibold text-left transition-colors focus-visible:outline-accent"
    :class="copied ? 'text-success' : 'text-accent hover:underline'">
    {{ copied ? '✓ 已複製' : code }}
  </button>
</template>
