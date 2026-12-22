<script setup lang="ts">
import { ref, watch, onMounted, onUnmounted } from "vue";
import { useRoute, useRouter } from "vue-router";
import { useStorage } from "@vueuse/core";
import UiIcon from "@/shared/UiIcon.vue";
import DockableSidebar from "@/components/layout/DockableSidebar.vue";
import NpDutySidebarCard from "@/components/NpDutySidebarCard.vue";
import MobileQrDialog from "@/components/MobileQrDialog.vue";
import ThemeToggle from "@/components/ThemeToggle.vue";


const route  = useRoute();
const router = useRouter();
const scheduleSidebarPinned = useStorage("medbase-schedule-sidebar-pinned", true);

// 手機版 QR code：側欄按鈕或 Ctrl+K（任一頁加 ?show=mobile-qr）開啟
const showMobileQr = ref(false);
watch(() => route.query.show, (show) => {
  if (show !== "mobile-qr") return;
  showMobileQr.value = true;
  const { show: _, ...query } = route.query;
  router.replace({ path: route.path, query });
}, { immediate: true });

interface NavItem { path: string; icon: InstanceType<typeof UiIcon>["$props"]["name"]; label: string }

const DEFAULT_NAV: NavItem[] = [
  { path: "/sets",        icon: "sets", label: "套組管理" },
  { path: "/items",       icon: "items", label: "自費品項" },
  { path: "/acp",         icon: "care", label: "ACP 評估" },
  { path: "/physicians",  icon: "user", label: "通訊錄" },
  { path: "/schedule",    icon: "calendar", label: "排班表" },
  { path: "/shift-memos", icon: "memo", label: "規則備忘錄" },
  { path: "/docs",        icon: "docs", label: "Markdown 文件" },
  { path: "/learning",    icon: "book", label: "學習資源" },
  { path: "/note-polish", icon: "ai", label: "AI 行政助手" },
  { path: "/research",    icon: "folder", label: "論文專案" },
];

const navItems = ref<NavItem[]>([...DEFAULT_NAV]);

const bottomNav: NavItem[] = [
  { path: "/ahk",      icon: "keyboard", label: "AHK 管理" },
  { path: "/data",     icon: "data", label: "資料管理" },
  { path: "/settings", icon: "settings", label: "設定" },
];

// ── Persist order ──────────────────────────────────────────────────────
const STORAGE_KEY = "sidebar-nav-order";

onMounted(() => {
  try {
    const saved: string[] = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "[]");
    if (!saved.length) return;
    const ordered = saved
      .map(p => DEFAULT_NAV.find(n => n.path === p))
      .filter(Boolean) as NavItem[];
    DEFAULT_NAV.forEach(item => {
      if (!ordered.find(o => o.path === item.path)) ordered.push(item);
    });
    navItems.value = ordered;
  } catch { /* ignore */ }
});

function saveOrder() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(navItems.value.map(n => n.path)));
}

// ── Pointer-based drag ─────────────────────────────────────────────────
const dragFrom   = ref<number | null>(null);
const dragTo     = ref<number | null>(null);
const isDragging = ref(false);
const ghost      = ref({ visible: false, y: 0, label: "", icon: DEFAULT_NAV[0].icon });

function onItemPointerDown(e: PointerEvent, index: number) {
  // Only main button
  if (e.button !== 0) return;
  e.preventDefault();

  dragFrom.value   = index;
  dragTo.value     = index;
  isDragging.value = false; // only set true after slight movement
  ghost.value      = { visible: false, y: e.clientY, label: navItems.value[index].label, icon: navItems.value[index].icon };

  document.addEventListener("pointermove", onDocPointerMove);
  document.addEventListener("pointerup",   onDocPointerUp);
}

function onDocPointerMove(e: PointerEvent) {
  if (dragFrom.value === null) return;

  // Activate drag after 4px movement
  if (!isDragging.value) {
    isDragging.value = true;
    ghost.value.visible = true;
  }

  ghost.value.y = e.clientY;

  // Find which nav item is under the cursor
  const els = document.querySelectorAll<HTMLElement>("[data-nav-index]");
  let found: number | null = null;
  els.forEach(el => {
    const rect = el.getBoundingClientRect();
    if (e.clientY >= rect.top && e.clientY < rect.bottom) {
      found = parseInt(el.dataset.navIndex ?? "-1");
    }
  });
  if (found !== null && found >= 0) dragTo.value = found;
}

function onDocPointerUp(_e: PointerEvent) {
  document.removeEventListener("pointermove", onDocPointerMove);
  document.removeEventListener("pointerup",   onDocPointerUp);

  const from = dragFrom.value;
  const to   = dragTo.value;

  // If we actually dragged (not just clicked) and moved to different position
  if (isDragging.value && from !== null && to !== null && from !== to) {
    const items = [...navItems.value];
    const [moved] = items.splice(from, 1);
    items.splice(to, 0, moved);
    navItems.value = items;
    saveOrder();
  } else if (!isDragging.value && from !== null) {
    // It was a click — navigate
    router.push(navItems.value[from].path);
  }

  dragFrom.value   = null;
  dragTo.value     = null;
  isDragging.value = false;
  ghost.value.visible = false;
}

onUnmounted(() => {
  document.removeEventListener("pointermove", onDocPointerMove);
  document.removeEventListener("pointerup",   onDocPointerUp);
});

</script>

<template>
  <DockableSidebar v-model="scheduleSidebarPinned" side="left" panel-id="app-sidebar"
    label="左側欄" :enabled="route.path === '/schedule'" :dragging="dragFrom !== null"
    v-slot="{ pinned, togglePin }">
  <aside class="flex flex-col w-[clamp(210px,12rem,254px)] shrink-0 h-screen overflow-y-auto border-r bg-surface border-hairline relative">

    <div class="flex items-center gap-0.5 h-16 pl-1.5 pr-2 shrink-0">
      <button type="button" @click="showMobileQr = true"
        title="顯示手機版安裝 QR code" aria-label="MedBase，開啟手機版 QR code"
        class="flex flex-1 min-w-0 items-center gap-1.5 rounded-lg p-1.5 text-xl font-bold text-fg hover:bg-accent/10 focus-visible:outline-accent cursor-pointer">
        <UiIcon name="care" class="size-8 p-1 rounded-lg bg-accent text-white shrink-0" />
        MedBase
      </button>
      <button v-if="route.path === '/schedule'" type="button" data-dock-pin
        class="grid size-7 shrink-0 place-items-center rounded hover:bg-raised focus-visible:outline-accent cursor-pointer"
        :class="pinned ? 'text-accent' : 'text-muted'"
        :aria-label="pinned ? '取消釘選左側欄' : '釘選左側欄'"
        :title="pinned ? '取消釘選左側欄，改為自動隱藏' : '釘選左側欄'"
        @click="togglePin">
        <UiIcon name="pin" class="size-4" :class="{ '-rotate-45': pinned }" />
      </button>
    </div>
    <NpDutySidebarCard class="mx-3 shrink-0" />

    <!-- Emergency protocol link (fixed) -->
    <div class="px-3 pb-2">
      <RouterLink
        to="/care"
        class="flex items-center gap-2 px-3 py-2.5 rounded-lg text-sm font-semibold transition-colors"
        :class="route.path === '/care'
          ? 'bg-danger text-white'
          : 'bg-danger/10 text-danger hover:bg-danger/20'"
      >
        <UiIcon name="care" />
        <span>處置及臨床工具</span>
      </RouterLink>
    </div>

    <!-- Divider -->
    <p class="px-5 py-1.5 text-xs text-muted">工作區</p>

    <!-- Nav items -->
    <nav class="flex-1 min-h-32 px-3 overflow-y-auto">
      <div
        v-for="(item, index) in navItems"
        :key="item.path"
        :data-nav-index="index"
        @pointerdown="onItemPointerDown($event, index)"
        class="flex items-center gap-2.5 px-3 py-1 rounded-lg text-sm select-none cursor-grab active:cursor-grabbing transition-colors"
        :class="[
          route.path === item.path ? 'bg-accent/10 text-accent font-semibold' : 'text-fg-secondary hover:bg-elevated hover:text-fg',
          dragFrom === index && isDragging ? 'opacity-30 bg-elevated' : '',
          dragTo === index && isDragging && dragFrom !== index ? 'ring-1 ring-accent/30 ring-inset' : '',
        ]"
      >
        <UiIcon :name="item.icon" />
        <span class="truncate">{{ item.label }}</span>
      </div>
    </nav>

    <div class="relative mx-3 border-t border-hairline">
      <details :open="bottomNav.some(item => item.path === route.path)">
        <summary class="cursor-pointer py-2 pl-2 pr-16 text-sm leading-5 text-fg-secondary">設定與管理</summary>
        <div class="pb-2">
          <RouterLink
            v-for="item in bottomNav" :key="item.path"
            :to="item.path"
            class="flex items-center gap-2.5 px-3 py-2 rounded-lg text-sm transition-colors"
            :class="route.path === item.path
              ? 'bg-accent/10 text-accent font-semibold'
              : 'text-fg-secondary hover:bg-elevated hover:text-fg'"
          >
            <UiIcon :name="item.icon" />
            <span>{{ item.label }}</span>
          </RouterLink>
        </div>
      </details>
      <div class="absolute top-1.5 right-2 flex">
        <ThemeToggle />
      </div>
    </div>
    <MobileQrDialog v-if="showMobileQr" @close="showMobileQr = false" />

    <!-- 版本號 -->
    <div class="px-3 pb-3 flex items-center gap-2">
      <span class="text-xs text-muted truncate" title="Copyright © 2026 stevedaydream">© 2026 stevedaydream</span>
      <span class="ml-auto shrink-0 text-xs text-muted">v1.4.2</span>
    </div>

    <!-- Drag ghost -->
    <Teleport to="body">
      <div
        v-if="ghost.visible"
        class="fixed left-2 z-50 flex items-center gap-2.5 px-3 py-2 rounded-lg text-sm bg-raised text-fg shadow-xl border border-hairline pointer-events-none"
        :style="{ top: `${ghost.y - 16}px`, width: '180px' }"
      >
        <UiIcon :name="ghost.icon" />
        <span class="truncate">{{ ghost.label }}</span>
      </div>
    </Teleport>

  </aside>
  </DockableSidebar>
</template>
