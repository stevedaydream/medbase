<script setup lang="ts">
import { ref, computed } from "vue";
import { useUiSettings, DEFAULT_SPOTLIGHT_SHORTCUT } from "@/stores/uiSettings";

/** 設定頁：全域搜尋小視窗的熱鍵、關閉時縮到系統匣（實際註冊在 App.vue → src-tauri/src/spotlight.rs） */
const ui = useUiSettings();
const recording = ref(false);
const hint = ref("");

/** KeyboardEvent.code → Tauri 快捷鍵的按鍵名稱 */
function keyName(code: string): string | null {
  if (/^Key[A-Z]$/.test(code)) return code.slice(3);
  if (/^Digit\d$/.test(code)) return code.slice(5);
  if (/^F([1-9]|1[0-9]|2[0-4])$/.test(code)) return code;
  const map: Record<string, string> = { Space: "Space", Period: "Period", Comma: "Comma", Slash: "Slash", Semicolon: "Semicolon", Quote: "Quote", Backquote: "Backquote", Minus: "Minus", Equal: "Equal", BracketLeft: "BracketLeft", BracketRight: "BracketRight", Backslash: "Backslash" };
  return map[code] ?? null;
}

function onKeydown(e: KeyboardEvent) {
  if (!recording.value) return;
  e.preventDefault();
  e.stopPropagation();
  if (e.key === "Escape") { recording.value = false; hint.value = ""; return; }
  const key = keyName(e.code);
  if (!key) { hint.value = "請按下修飾鍵（Ctrl／Alt／Shift）加一個英數字或 F 鍵"; return; }
  const mods = [e.ctrlKey && "Ctrl", e.altKey && "Alt", e.shiftKey && "Shift", e.metaKey && "Super"].filter(Boolean) as string[];
  if (!mods.length && !key.startsWith("F")) { hint.value = "至少要搭配一個修飾鍵（Ctrl／Alt／Shift）"; return; }
  if (mods.length === 1 && mods[0] === "Shift") { hint.value = "只加 Shift 會影響打字，請再加 Ctrl 或 Alt"; return; }
  ui.spotlightShortcut = [...mods, key].join("+");
  recording.value = false;
  hint.value = mods.join("+") === "Ctrl" && key === "K"
    ? "注意：Ctrl+K 設成全域後，瀏覽器、Word、Teams 裡的 Ctrl+K 會被 MedBase 搶走"
    : "";
}

const label = computed(() => recording.value ? "請按下新的組合鍵…（Esc 取消）" : (ui.spotlightShortcut || "已停用"));
</script>

<template>
  <section class="bg-surface rounded-2xl border border-hairline p-5 shadow-xl space-y-4">
    <h2 class="text-xs font-black text-muted">全域搜尋小視窗 (Spotlight)</h2>
    <p class="text-xs text-muted leading-relaxed">
      MedBase 開著時（即使縮小或在系統匣），在任何程式中按快捷鍵就能叫出搜尋小視窗：
      Enter 複製院內碼等可複製的值，Ctrl+Enter 回到 MedBase 開啟該筆，右側直接顯示內容。
      主視窗裡的 Ctrl+K 搜尋維持不變。
    </p>

    <div class="flex flex-wrap items-center gap-3">
      <p class="text-xs text-fg-secondary font-bold w-16 shrink-0">快捷鍵</p>
      <button
        @click="recording = !recording; hint = ''" @keydown="onKeydown" @blur="recording = false"
        class="min-w-48 px-4 py-2 rounded-xl text-sm font-mono font-bold border transition-all cursor-pointer"
        :class="recording ? 'border-accent bg-accent/10 text-accent animate-pulse' : 'border-hairline bg-elevated text-fg hover:bg-raised'"
      >{{ label }}</button>
      <button v-if="ui.spotlightShortcut !== DEFAULT_SPOTLIGHT_SHORTCUT" @click="ui.spotlightShortcut = DEFAULT_SPOTLIGHT_SHORTCUT; hint = ''"
        class="px-3 py-2 rounded-xl text-xs border border-hairline text-fg-secondary hover:bg-raised cursor-pointer">恢復預設 {{ DEFAULT_SPOTLIGHT_SHORTCUT }}</button>
      <button v-if="ui.spotlightShortcut" @click="ui.spotlightShortcut = ''; hint = ''"
        class="px-3 py-2 rounded-xl text-xs border border-hairline text-fg-secondary hover:bg-raised cursor-pointer">停用</button>
    </div>
    <p v-if="hint" class="text-xs text-warning">{{ hint }}</p>

    <label class="flex items-center gap-3 cursor-pointer">
      <input type="checkbox" v-model="ui.closeToTray" class="size-4 accent-accent" />
      <span class="text-sm text-fg">按視窗的 X 時縮到系統匣（右下角），不結束程式</span>
    </label>
    <p class="text-xs text-muted">要完全結束：在系統匣的 MedBase 圖示按右鍵 →「結束 MedBase」。取消勾選則按 X 直接結束。</p>
  </section>
</template>
