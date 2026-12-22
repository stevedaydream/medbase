<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";
import { useEventListener } from "@vueuse/core";

const props = withDefaults(defineProps<{
  side: "left" | "right";
  panelId: string;
  label: string;
  enabled?: boolean;
  dragging?: boolean;
}>(), { enabled: true, dragging: false });
const pinned = defineModel<boolean>({ required: true });
const revealed = ref(false);
const dock = ref<HTMLElement | null>(null);
const panel = ref<HTMLElement | null>(null);
const handle = ref<HTMLButtonElement | null>(null);
const floating = computed(() => props.enabled && !pinned.value);
const hidden = computed(() => floating.value && !revealed.value);

watch(floating, () => { revealed.value = false; });

function reveal() {
  if (floating.value) revealed.value = true;
}

function dismiss() {
  if (!revealed.value) return;
  if (panel.value?.contains(document.activeElement)) handle.value?.focus({ preventScroll: true });
  revealed.value = false;
}

function onPointerLeave() {
  if (!props.dragging) dismiss();
}

watch(() => props.dragging, dragging => {
  if (!dragging && !dock.value?.matches(":hover")) dismiss();
});

function onEscape(event: KeyboardEvent) {
  if (!revealed.value) return;
  event.stopPropagation();
  dismiss();
}

async function togglePin() {
  pinned.value = !pinned.value;
  await nextTick();
  if (floating.value) handle.value?.focus({ preventScroll: true });
  else panel.value?.querySelector<HTMLButtonElement>("[data-dock-pin]")?.focus({ preventScroll: true });
}

useEventListener(document, "pointerdown", event => {
  if (revealed.value && dock.value && !event.composedPath().includes(dock.value)) dismiss();
}, { capture: true });

defineExpose({ reveal });
</script>

<template>
  <div ref="dock" class="relative h-full shrink-0" :class="{ 'w-6 z-60': floating }"
    @pointerleave="onPointerLeave" @keydown.esc="onEscape">
    <button v-if="floating" ref="handle" type="button"
      class="relative z-10 flex h-full w-full items-start justify-center border-hairline bg-surface pt-6 text-muted hover:text-accent focus-visible:outline-accent cursor-pointer"
      :class="side === 'left' ? 'border-r' : 'border-l'"
      :aria-label="`釘選${label}`" :title="`滑鼠移入可展開，點擊可釘選${label}`"
      :aria-controls="panelId" :aria-expanded="!hidden"
      @pointerenter="reveal" @click="togglePin">
      <span aria-hidden="true">{{ side === "left" ? "›" : "‹" }}</span>
    </button>

    <div :id="panelId" ref="panel" class="h-full"
      :class="[
        floating ? 'absolute inset-y-0 shadow-xl transition-[translate,opacity] duration-150 ease-out motion-reduce:transition-none' : '',
        floating && side === 'left' ? 'left-full' : '',
        floating && side === 'right' ? 'right-full' : '',
        hidden ? (side === 'left' ? '-translate-x-full opacity-0 pointer-events-none' : 'translate-x-full opacity-0 pointer-events-none') : '',
      ]" :inert="hidden">
      <slot :pinned="pinned" :toggle-pin="togglePin" />
    </div>
  </div>
</template>
