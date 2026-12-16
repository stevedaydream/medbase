<script setup lang="ts">
const props = defineProps<{ code: string }>();
const emit = defineEmits<{ message: [message: string] }>();

async function copy() {
  const code = props.code;
  try {
    await navigator.clipboard.writeText(code);
    emit("message", "已複製院內碼 " + code);
  } catch {
    emit("message", "複製失敗，請手動選取院內碼 " + code);
  }
}
</script>

<template>
  <button type="button" :title="`複製院內碼 ${code}`" @click.stop.prevent="copy"
    class="cursor-pointer select-all font-mono text-sm font-semibold text-accent text-left hover:underline focus-visible:outline-accent">
    {{ code }}
  </button>
</template>
