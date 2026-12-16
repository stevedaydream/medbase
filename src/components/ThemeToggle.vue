<script setup lang="ts">
import { useUiSettings } from "@/stores/uiSettings";

/**
 * 深淺色切換開關（Day / Night）：淺色＝淺底、圓鈕在左顯示太陽；深色＝深藍底浮出星點、圓鈕滑到右邊換成月亮。
 * 圖示先換、圓鈕帶彈性滑過去、底色同時漸變；系統設定「減少動態效果」時只換狀態不播動畫。
 */
const ui = useUiSettings();

/** 星點位置（相對軌道，百分比）與大小、出現延遲 */
const STARS = [
  { x: 18, y: 30, s: 2, d: 60 },
  { x: 34, y: 64, s: 1.5, d: 120 },
  { x: 46, y: 26, s: 1.5, d: 0 },
  { x: 26, y: 50, s: 1, d: 180 },
];
</script>

<template>
  <button
    type="button"
    role="switch"
    :aria-checked="ui.resolvedDark"
    :aria-label="ui.resolvedDark ? '深色模式，切換為淺色' : '淺色模式，切換為深色'"
    :title="ui.resolvedDark ? '切換為淺色' : '切換為深色'"
    class="theme-toggle"
    :class="{ dark: ui.resolvedDark }"
    @click="ui.toggleTheme()"
  >
    <span class="track">
      <span v-for="(st, i) in STARS" :key="i" class="star"
        :style="{ left: `${st.x}%`, top: `${st.y}%`, width: `${st.s}px`, height: `${st.s}px`, transitionDelay: `${st.d}ms` }" />
    </span>
    <span class="knob">
      <!-- 太陽 -->
      <svg class="icon sun" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
        <circle cx="12" cy="12" r="4" />
        <path d="M12 2.5v2M12 19.5v2M4.6 4.6l1.4 1.4M18 18l1.4 1.4M2.5 12h2M19.5 12h2M4.6 19.4 6 18M18 6l1.4-1.4" />
      </svg>
      <!-- 月亮 -->
      <svg class="icon moon" viewBox="0 0 24 24" fill="currentColor">
        <path d="M20.5 14.6A8.5 8.5 0 0 1 9.4 3.5a8.5 8.5 0 1 0 11.1 11.1Z" />
      </svg>
    </span>
  </button>
</template>

<style scoped>
.theme-toggle {
  --w: 2.75rem;
  --h: 1.5rem;
  --pad: 0.15rem;
  --knob: calc(var(--h) - var(--pad) * 2);
  position: relative;
  width: var(--w);
  height: var(--h);
  flex-shrink: 0;
  border-radius: 9999px;
  cursor: pointer;
  -webkit-tap-highlight-color: transparent;
}
.theme-toggle:focus-visible { outline: 2px solid var(--color-accent); outline-offset: 2px; }

.track {
  position: absolute;
  inset: 0;
  overflow: hidden;
  border-radius: inherit;
  background: #e4e4e7;
  box-shadow: inset 0 1px 3px rgb(0 0 0 / 0.18);
  transition: background-color 380ms ease;
}
/* 深色側欄上要看得出軌道：稍亮的深藍＋一圈細外框 */
.dark .track { background: #2b3550; box-shadow: inset 0 1px 3px rgb(0 0 0 / 0.5), inset 0 0 0 1px rgb(255 255 255 / 0.14); }

.star {
  position: absolute;
  border-radius: 9999px;
  background: #fff;
  opacity: 0;
  transform: translateY(3px) scale(0.4);
  transition: opacity 300ms ease, transform 400ms ease;
}
.dark .star { opacity: 0.85; transform: none; }

.knob {
  position: absolute;
  top: var(--pad);
  left: var(--pad);
  width: var(--knob);
  height: var(--knob);
  border-radius: 9999px;
  background: #fff;
  color: #52525b;
  box-shadow: 0 2px 5px rgb(0 0 0 / 0.25), 0 0 0 0.5px rgb(0 0 0 / 0.06);
  /* 稍微超過再回彈 */
  transition: transform 420ms cubic-bezier(0.34, 1.45, 0.5, 1), color 300ms ease;
}
.dark .knob {
  transform: translateX(calc(var(--w) - var(--knob) - var(--pad) * 2));
  color: #1e2433;
}
.theme-toggle:active .knob { width: calc(var(--knob) + 0.25rem); }
.dark:active .knob { transform: translateX(calc(var(--w) - var(--knob) - var(--pad) * 2 - 0.25rem)); }

.icon {
  position: absolute;
  inset: 0;
  margin: auto;
  width: 62%;
  height: 62%;
  transition: opacity 160ms ease, transform 300ms cubic-bezier(0.34, 1.45, 0.5, 1);
}
.sun { opacity: 1; transform: none; }
.moon { opacity: 0; transform: rotate(-70deg) scale(0.5); }
.dark .sun { opacity: 0; transform: rotate(90deg) scale(0.5); }
.dark .moon { opacity: 1; transform: none; }

@media (prefers-reduced-motion: reduce) {
  .track, .star, .knob, .icon { transition: none; }
}
</style>
