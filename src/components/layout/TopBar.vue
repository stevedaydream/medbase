<script setup lang="ts">
import UiIcon from "@/shared/UiIcon.vue";
import { useRoute } from "vue-router";

const route = useRoute();

const emit = defineEmits<{ openSearch: [] }>();
</script>

<template>
  <header class="flex items-center justify-between h-16 px-5 shrink-0 bg-sunken border-hairline">
    <!-- Page title -->
    <h1 class="text-2xl font-bold text-fg">
      {{ route.meta.title as string ?? 'MedBase' }}
    </h1>

    <div class="flex items-center gap-3">
      <!-- Omnibar hint -->
      <button
        @click="emit('openSearch')"
        class="flex items-center gap-2 px-3 h-10 w-[min(30vw,24rem)] rounded-lg border border-hairline text-sm bg-elevated text-fg-secondary hover:bg-raised transition-colors cursor-pointer"
      >
        <UiIcon name="search" />全域搜尋
        <kbd class="ml-auto font-mono px-1 py-0.5 rounded text-xs bg-raised">Ctrl K</kbd>
      </button>
    </div>
  </header>
</template>
