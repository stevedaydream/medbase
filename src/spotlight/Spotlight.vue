<script setup lang="ts">
import { ref, computed, watch, onMounted, onUnmounted, nextTick } from "vue";
import { loadAllHits } from "@/search";
import { searchHits, type SearchHit, type SearchPreview } from "@/search/types";
import { useUiSettings, type FontSize, type Theme } from "@/stores/uiSettings";

/**
 * 全域搜尋小視窗（類似 macOS Spotlight）：程式開著時，在任何地方按熱鍵叫出（src-tauri/src/spotlight.rs）。
 * Enter 複製（有院內碼等可複製值時）或開啟；Ctrl+Enter 一律到主視窗開啟該筆；右側直接顯示內容。
 */
const IS_TAURI = "__TAURI_INTERNALS__" in window;
const ui = useUiSettings();

const query = ref("");
const inputRef = ref<HTMLInputElement | null>(null);
const listRef = ref<HTMLElement | null>(null);
const allHits = ref<SearchHit[]>([]);
const loading = ref(false);
const activeIdx = ref(0);
const flash = ref("");
let flashTimer: ReturnType<typeof setTimeout> | null = null;

const results = computed(() => (query.value.trim() ? searchHits(allHits.value, query.value, 8, 60) : []));
const active = computed<SearchHit | undefined>(() => results.value[activeIdx.value]);
watch(results, () => { activeIdx.value = 0; });

// ── 開啟時：同步主視窗的外觀設定、選取上次的字、重新讀索引（資料可能在主視窗改過）
async function refresh() {
  const theme = localStorage.getItem("ui-theme") as Theme | null;
  const size = localStorage.getItem("ui-font-size") as FontSize | null;
  if (theme) ui.theme = theme;
  if (size) ui.fontSize = size;
  ui.load();
  await nextTick();
  inputRef.value?.focus();
  inputRef.value?.select();
  loading.value = !allHits.value.length;
  try { allHits.value = await loadAllHits(); } catch { /* 主視窗資料庫還沒開好 */ }
  loading.value = false;
  previewCache.clear();
  loadPreview();
}

async function hide() {
  if (IS_TAURI) {
    const { invoke } = await import("@tauri-apps/api/core");
    await invoke("hide_spotlight");
  }
}

async function openInMain(hit: SearchHit) {
  if (IS_TAURI) {
    const { invoke } = await import("@tauri-apps/api/core");
    await invoke("spotlight_open_main", { route: hit.route });
  } else {
    window.open(hit.route, "_blank");
  }
}

/** 多行內容只取第一行，後面還有就加「…」 */
function firstLine(v: string) {
  const lines = v.split(/\r?\n/).filter(l => l.trim());
  return (lines[0] ?? "") + (lines.length > 1 ? " …" : "");
}

async function copy(text: string, label = "已複製") {
  await navigator.clipboard.writeText(text);
  flash.value = `${label}：${text.length > 40 ? text.slice(0, 40) + "…" : text}`;
  if (flashTimer) clearTimeout(flashTimer);
  flashTimer = setTimeout(() => { flash.value = ""; }, 1500);
}

/** Enter：有可複製值就複製後收起（方便直接貼到 HIS），否則到主視窗開啟 */
async function primary(hit: SearchHit) {
  if (hit.copy) {
    await copy(hit.copy.text, hit.copy.label);
    setTimeout(hide, 350);
  } else {
    await openInMain(hit);
  }
}

function onKeydown(e: KeyboardEvent) {
  const n = results.value.length;
  if (e.key === "ArrowDown" && n) { activeIdx.value = (activeIdx.value + 1) % n; e.preventDefault(); }
  else if (e.key === "ArrowUp" && n) { activeIdx.value = (activeIdx.value - 1 + n) % n; e.preventDefault(); }
  else if (e.key === "Enter" && active.value) {
    e.preventDefault();
    if (e.ctrlKey || e.metaKey) openInMain(active.value);
    else primary(active.value);
  } else if (e.key === "Escape") {
    e.preventDefault();
    if (query.value) query.value = "";
    else hide();
  }
}

watch(activeIdx, async () => {
  await nextTick();
  listRef.value?.querySelector<HTMLElement>(`[data-idx="${activeIdx.value}"]`)?.scrollIntoView({ block: "nearest" });
});

// ── 右側預覽：選到才讀，同一筆讀過就快取；換得太快時只採用最後一次
const previewCache = new Map<string, SearchPreview>();
const preview = ref<SearchPreview | null>(null);
const previewLoading = ref(false);
let previewSeq = 0;
let previewTimer: ReturnType<typeof setTimeout> | null = null;
const keyOf = (h: SearchHit) => `${h.type}|${h.route}|${h.label}`;

function loadPreview() {
  if (previewTimer) clearTimeout(previewTimer);
  const hit = active.value;
  preview.value = null;
  if (!hit?.preview) { previewLoading.value = false; return; }
  const key = keyOf(hit);
  const cached = previewCache.get(key);
  if (cached) { preview.value = cached; previewLoading.value = false; return; }
  previewLoading.value = true;
  const seq = ++previewSeq;
  previewTimer = setTimeout(async () => {
    try {
      const p = await hit.preview!();
      previewCache.set(key, p);
      if (seq === previewSeq) preview.value = p;
    } catch { /* 讀不到就只顯示標題 */ }
    if (seq === previewSeq) previewLoading.value = false;
  }, 80);
}
watch(active, loadPreview);

const hasPreviewContent = computed(() => {
  const p = preview.value;
  return !!p && (!!p.fields?.length || !!p.sections?.some(s => s.lines.length) || !!p.text);
});

// ── 視窗事件
const unlisteners: (() => void)[] = [];
onMounted(async () => {
  ui.load();
  if (!IS_TAURI) { refresh(); return; }
  const { listen } = await import("@tauri-apps/api/event");
  const { getCurrentWindow } = await import("@tauri-apps/api/window");
  unlisteners.push(await listen("spotlight-open", () => { refresh(); }));
  // 點到別的地方就收起
  unlisteners.push(await getCurrentWindow().onFocusChanged(({ payload: focused }) => { if (!focused) hide(); }));
});
onUnmounted(() => {
  unlisteners.forEach(u => u());
  if (flashTimer) clearTimeout(flashTimer);
  if (previewTimer) clearTimeout(previewTimer);
});

const typeColors: Record<string, string> = {
  "疾病": "bg-warning/10 text-warning",
  "判讀": "bg-danger/10 text-danger",
};
const shortcutLabel = computed(() => ui.spotlightShortcut || "（未設定）");
</script>

<template>
  <div class="flex flex-col h-screen overflow-hidden bg-surface text-fg border border-hairline">
    <!-- 輸入列：整條可拖曳移動視窗 -->
    <div class="flex items-center gap-3 px-4 h-14 shrink-0 border-b border-hairline" data-tauri-drag-region>
      <svg class="size-5 text-muted shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></svg>
      <input
        ref="inputRef"
        v-model="query"
        @keydown="onKeydown"
        placeholder="搜尋套組、自費品項、醫囑、人員分機、手冊、備忘錄…"
        class="flex-1 bg-transparent text-lg placeholder-muted focus:outline-none"
        autofocus
      />
      <span v-if="loading" class="text-xs text-muted animate-pulse">載入中…</span>
    </div>

    <div class="flex flex-1 min-h-0">
      <!-- 結果清單 -->
      <ul ref="listRef" class="w-80 shrink-0 overflow-y-auto py-1 border-r border-hairline">
        <li v-if="!query.trim()" class="px-4 py-8 text-sm text-muted leading-relaxed">
          輸入關鍵字開始搜尋，可用空白分隔多個字。<br />
          <span class="text-xs">{{ shortcutLabel }} 隨時叫出／收起</span>
        </li>
        <li v-else-if="!results.length && !loading" class="px-4 py-8 text-sm text-muted text-center">無結果</li>
        <li
          v-for="(r, idx) in results" :key="`${r.type}-${r.route}-${idx}`" :data-idx="idx"
          @click="activeIdx = idx" @dblclick="primary(r)"
          class="flex items-center gap-2.5 px-3 py-2 cursor-pointer"
          :class="activeIdx === idx ? 'bg-accent/10' : 'hover:bg-elevated'"
        >
          <span class="px-1.5 py-0.5 rounded text-xs font-semibold shrink-0 min-w-8 text-center"
            :class="typeColors[r.type] ?? 'bg-accent/10 text-accent'">{{ r.type }}</span>
          <div class="flex-1 min-w-0">
            <p class="text-sm truncate" :class="activeIdx === idx ? 'text-accent font-semibold' : 'text-fg'">{{ r.label }}</p>
            <p class="text-xs text-muted truncate">{{ r.sub }}</p>
          </div>
        </li>
      </ul>

      <!-- 預覽 -->
      <section class="flex-1 min-w-0 overflow-y-auto p-4 space-y-4">
        <template v-if="active">
          <div>
            <p class="text-xs text-muted">{{ active.type }}</p>
            <h2 class="text-lg font-bold leading-snug select-text">{{ active.label }}</h2>
            <p v-if="active.sub" class="text-sm text-fg-secondary select-text">{{ active.sub }}</p>
          </div>

          <div class="flex flex-wrap gap-2">
            <button v-if="active.copy" @click="primary(active)"
              class="px-3 py-1.5 rounded-lg text-sm font-semibold bg-accent text-white hover:opacity-90 cursor-pointer">
              {{ active.copy.label }} <kbd class="ml-1 text-xs opacity-80">↵</kbd>
            </button>
            <button @click="openInMain(active)"
              class="px-3 py-1.5 rounded-lg text-sm border border-hairline hover:bg-elevated cursor-pointer"
              :class="active.copy ? '' : 'font-semibold'">
              在 MedBase 開啟 <kbd class="ml-1 text-xs text-muted">{{ active.copy ? 'Ctrl+↵' : '↵' }}</kbd>
            </button>
          </div>

          <p v-if="previewLoading" class="text-sm text-muted animate-pulse">讀取內容…</p>
          <template v-else-if="preview && hasPreviewContent">
            <dl v-if="preview.fields?.length" class="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 text-sm">
              <template v-for="(f, fi) in preview.fields" :key="fi">
                <dt class="text-muted whitespace-nowrap">{{ f.label }}</dt>
                <dd class="min-w-0 flex items-start gap-2">
                  <span v-if="f.clamp" @click="copy(f.value, `已複製${f.label}`)" :title="f.value"
                    class="min-w-0 truncate cursor-copy hover:text-accent">{{ firstLine(f.value) }}</span>
                  <span v-else class="select-text wrap-break-word">{{ f.value }}</span>
                  <button v-if="f.copy" @click="copy(f.value, f.clamp ? `已複製${f.label}` : undefined)"
                    class="shrink-0 text-xs px-1.5 rounded bg-elevated text-muted hover:text-accent cursor-pointer">複製</button>
                </dd>
              </template>
            </dl>

            <div v-for="(s, si) in preview.sections?.filter(x => x.lines.length)" :key="si" class="space-y-1">
              <div class="flex items-center gap-2">
                <h3 class="text-xs font-bold text-muted">{{ s.title }}</h3>
                <button @click="copy(s.lines.join('\n'), `已複製${s.title}`)"
                  class="text-xs px-1.5 rounded bg-elevated text-muted hover:text-accent cursor-pointer">複製整段</button>
              </div>
              <ul class="text-sm space-y-0.5">
                <li v-for="(line, i) in s.lines" :key="i" @click="copy(line)" title="點一下複製這行"
                  class="px-2 py-0.5 -mx-2 rounded cursor-copy hover:bg-elevated select-text wrap-break-word">{{ line }}</li>
              </ul>
            </div>

            <p v-if="preview.text" class="text-sm whitespace-pre-wrap select-text text-fg-secondary">{{ preview.text }}</p>
          </template>
          <p v-else-if="!active.preview" class="text-sm text-muted">這類項目沒有預覽，按「在 MedBase 開啟」查看。</p>
        </template>
      </section>
    </div>

    <!-- 底列 -->
    <div class="flex items-center gap-4 px-4 h-8 shrink-0 border-t border-hairline text-xs text-muted">
      <span>↑↓ 選擇</span>
      <span>↵ 複製／開啟</span>
      <span>Ctrl+↵ 在 MedBase 開啟</span>
      <span>點預覽的行可複製</span>
      <span v-if="flash" class="ml-auto text-success font-semibold truncate">✓ {{ flash }}</span>
      <span v-else class="ml-auto">Esc 關閉</span>
    </div>
  </div>
</template>
