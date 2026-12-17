<script setup lang="ts">
import { ref, computed } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { apiLogin, ApiError } from '../lib/api'
import { session, setLoggedIn, type MobileUser } from '../lib/session'
import { catActive, chooseSkin, decor, fx, loadError, pack, reduceMotion } from '../themes/registry'
import { onUnmounted } from 'vue'

const looking = ref<'up' | 'down' | ''>('')
const waving = ref(false)
let pawTimer = 0
function reach(side: 'up' | 'down') {
  if (side !== looking.value) {
    clearTimeout(pawTimer)
    waving.value = false
  }
  looking.value = side
  if (!catActive.value || fx.value !== 'full' || waving.value) return
  waving.value = true
  pawTimer = window.setTimeout(() => { waving.value = false }, side === 'up' ? 370 : 610)
}
onUnmounted(() => clearTimeout(pawTimer))

/**
 * 以通訊錄的 HIS 帳號＋HIS 密碼登入（ADR-013）。
 * 動畫（Glassy Login）：按鈕縮成圓圈轉圈 → 成功打勾 → 卡片翻面打招呼＋紙花 → 進入首頁。
 * 登入狀態等動畫播完才寫入：寫入後 App 會立刻導離登入頁，動畫會被打斷。
 */
const route = useRoute()
const router = useRouter()
const his = ref('')
const password = ref('')
const showPw = ref(false)
const error = ref('')
const shake = ref(false)

type Phase = 'idle' | 'loading' | 'success' | 'flipped'
const phase = ref<Phase>('idle')
const welcomeName = ref('')
const wait = (ms: number) => new Promise(r => setTimeout(r, reduceMotion.value || (catActive.value && fx.value !== 'full') ? 0 : ms))

const canSubmit = computed(() => !!his.value.trim() && !!password.value && phase.value === 'idle')

async function submit() {
  if (!canSubmit.value) return
  phase.value = 'loading'
  error.value = ''
  let result: { token: string; user: MobileUser }
  try {
    result = await apiLogin(his.value.trim(), password.value)
  } catch (e) {
    error.value = e instanceof ApiError ? e.message : '登入失敗'
    phase.value = 'idle'
    shake.value = true
    setTimeout(() => { shake.value = false }, 450)
    return
  }
  welcomeName.value = result.user.name
  phase.value = 'success'
  await wait(650)
  phase.value = 'flipped'
  await wait(800)
  await setLoggedIn(result.token, result.user, password.value)
  password.value = ''
  router.replace(typeof route.query.next === 'string' ? route.query.next : '/')
}

// 紙花：角度、距離、顏色、旋轉隨機，用 CSS 變數交給動畫
const CONFETTI_COLORS = ['var(--color-accent)', 'var(--color-success)', 'var(--color-warning)', 'var(--color-danger)', '#ffffff']
const confetti = Array.from({ length: 28 }, (_, i) => {
  const a = (i / 28) * Math.PI * 2 + Math.random() * 0.4
  const d = 90 + Math.random() * 80
  return {
    x: `${Math.cos(a) * d}px`, y: `${Math.sin(a) * d - 30}px`, r: `${Math.round(Math.random() * 540 - 270)}deg`,
    c: CONFETTI_COLORS[i % CONFETTI_COLORS.length], w: `${4 + Math.round(Math.random() * 3)}px`, delay: `${Math.round(Math.random() * 120)}ms`,
  }
})
const initial = computed(() => welcomeName.value.slice(-2) || '你')
</script>

<template>
  <div class="login-bg min-h-dvh flex flex-col items-center justify-center p-6 bg-sunken safe-top overflow-hidden">
    <!-- 背景漂浮的模糊圓球（主色） -->
    <span class="orb orb-1" aria-hidden="true" />
    <span class="orb orb-2" aria-hidden="true" />
    <span class="orb orb-3" aria-hidden="true" />

    <div class="flip-scene w-full max-w-sm" :class="{ shake }">
      <div class="flip-card" :class="{ flipped: phase === 'flipped' }">
        <!-- 正面：登入表單 -->
        <form @submit.prevent="submit" class="glass face front p-6 space-y-4" :inert="phase === 'flipped'">
          <div>
            <component v-if="catActive && decor!=='off'" :is="pack?.Scene" mode="login" :motion="fx" />
            <div v-else class="size-10 rounded-xl bg-accent text-white grid place-items-center text-lg font-black shadow-lg">M</div>
            <h1 class="mt-4 text-2xl font-black text-fg">歡迎回來</h1>
            <p class="mt-1 text-sm text-fg-secondary">以 HIS 帳號與密碼登入 MedBase</p>
          </div>
          <p v-if="session.notice" class="px-3 py-2 rounded-xl bg-warning/10 text-warning text-sm font-bold">{{ session.notice }}</p>

          <label class="field account">
            <span class="field-label">HIS 帳號（員工編號）</span>
            <input v-model="his" @focus="reach('up')" @input="reach('up')" @blur="looking=''" inputmode="numeric" autocomplete="username" autocapitalize="off" autocorrect="off"
              :disabled="phase !== 'idle'" class="field-input font-mono" />
            <span v-if="catActive && decor!=='off'" class="climber" aria-hidden="true"
              :class="[looking,{ waving }]" />
          </label>
          <label class="field">
            <span class="field-label">HIS 密碼</span>
            <span class="flex items-center">
              <input v-model="password" @focus="reach('down')" @input="reach('down')" @blur="looking=''" :type="showPw ? 'text' : 'password'" autocomplete="current-password"
                :disabled="phase !== 'idle'" class="field-input flex-1 min-w-0" />
              <button type="button" class="eye" :aria-label="showPw ? '隱藏密碼' : '顯示密碼'" @click="showPw = !showPw">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" class="size-5">
                  <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z" />
                  <circle cx="12" cy="12" r="3" />
                  <path v-if="showPw" d="M3 3l18 18" />
                </svg>
              </button>
            </span>
          </label>

          <p v-if="error" class="text-sm text-danger font-bold" role="alert">{{ error }}</p>

          <!-- 登入鈕：載入時縮成圓圈轉圈，成功變綠色打勾 -->
          <div class="flex justify-center">
            <button type="submit" :disabled="!canSubmit && phase === 'idle'" class="submit" :class="phase"
              :aria-label="phase === 'loading' ? '登入中' : phase === 'idle' ? '登入' : '登入成功'">
              <span v-if="phase === 'idle'" class="submit-text">登入</span>
              <component v-else-if="phase==='loading' && catActive && fx==='full'" :is="pack?.Mouse" />
              <span v-else-if="phase==='loading' && catActive && fx==='off'">…</span>
              <span v-else-if="phase === 'loading'" class="spinner" />
              <svg v-else viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" class="check">
                <path d="M5 12.5l4.5 4.5L19 7.5" />
              </svg>
            </button>
          </div>
          <p class="text-xs text-muted leading-relaxed">
            帳密與院內 HIS 相同，須已登錄於 MedBase 通訊錄。醫院變更密碼後，請同步更新通訊錄。
          </p>
          <button type="button" class="text-sm font-bold text-accent w-full min-h-10" :disabled="phase!=='idle'"
            @click="chooseSkin(catActive ? 'default' : 'cat')">{{ catActive ? '切換預設主題' : '試用喵咪主題' }}</button>
          <p v-if="!catActive && loadError" class="text-sm text-muted">{{ loadError }}</p>
        </form>

        <!-- 背面：打招呼 -->
        <div class="glass face back p-6 flex flex-col items-center justify-center text-center" aria-live="polite">
          <div class="relative">
            <div class="size-20 rounded-full bg-accent text-white grid place-items-center text-2xl font-black shadow-xl">{{ initial }}</div>
            <span class="absolute -right-0.5 -bottom-0.5 size-7 rounded-full bg-success text-white grid place-items-center ring-4 ring-surface">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" class="size-4"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>
            </span>
            <template v-if="phase === 'flipped'">
              <i v-for="(p, i) in confetti" :key="i" class="confetti" aria-hidden="true"
                :style="{ '--x': p.x, '--y': p.y, '--r': p.r, background: p.c, width: p.w, animationDelay: p.delay }" />
            </template>
          </div>
          <p v-if="phase === 'flipped'" class="mt-5 text-2xl font-black text-fg">嗨，{{ welcomeName }}</p>
          <p class="mt-1 text-sm text-fg-secondary">歡迎回到 MedBase</p>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.login-bg { position: relative; }

/* ── 背景圓球 ── */
.orb {
  position: absolute;
  border-radius: 9999px;
  background: radial-gradient(circle at 30% 30%, color-mix(in srgb, var(--color-accent) 55%, white), var(--color-accent));
  opacity: 0.35;
  filter: blur(2px);
  pointer-events: none;
  animation: orb-float 9s ease-in-out infinite alternate;
}
.orb-1 { width: 9rem; height: 9rem; top: 8%; left: -2.5rem; }
.orb-2 { width: 4rem; height: 4rem; top: 18%; right: 1.5rem; animation-duration: 7s; animation-delay: -2s; }
.orb-3 { width: 6rem; height: 6rem; bottom: 10%; right: -1.5rem; animation-duration: 11s; animation-delay: -4s; }
@keyframes orb-float {
  from { transform: translate(0, 0); }
  to   { transform: translate(14px, -22px); }
}

/* ── 玻璃卡片與翻面 ── */
.flip-scene { position: relative; z-index: 1; perspective: 1200px; }
.flip-card { position: relative; transform-style: preserve-3d; transition: transform 700ms cubic-bezier(0.65, 0, 0.35, 1); }
.flip-card.flipped { transform: rotateY(180deg); }
.face { backface-visibility: hidden; -webkit-backface-visibility: hidden; }
.back { position: absolute; inset: 0; transform: rotateY(180deg); }
.glass {
  border-radius: 1.5rem;
  background: color-mix(in srgb, var(--color-surface) 72%, transparent);
  border: 1px solid color-mix(in srgb, white 45%, transparent);
  box-shadow: 0 20px 50px -20px color-mix(in srgb, var(--color-accent) 45%, transparent), inset 0 1px 0 color-mix(in srgb, white 60%, transparent);
  backdrop-filter: blur(18px) saturate(1.3);
  -webkit-backdrop-filter: blur(18px) saturate(1.3);
}

.shake { animation: shake 420ms ease; }
@keyframes shake {
  20%, 60% { transform: translateX(-8px); }
  40%, 80% { transform: translateX(8px); }
}

/* ── 輸入欄：標籤放在框內上方，聚焦時外框亮起 ── */
.field {
  display: block;
  padding: 0.5rem 0.875rem 0.375rem;
  border-radius: 0.875rem;
  background: color-mix(in srgb, var(--color-surface) 80%, transparent);
  border: 1.5px solid var(--color-hairline);
  transition: border-color 200ms ease, box-shadow 200ms ease;
}
.field:focus-within {
  border-color: var(--color-accent);
  box-shadow: 0 0 0 4px color-mix(in srgb, var(--color-accent) 15%, transparent);
}
.field-label { display: block; font-size: 0.7rem; font-weight: 700; color: var(--color-muted); }
.field-input { width: 100%; height: 1.75rem; background: transparent; outline: none; font-size: 1rem; color: var(--color-fg); }
.eye { padding: 0.25rem; margin-right: -0.25rem; color: var(--color-muted); }

/* ── 登入鈕：寬 → 圓 ── */
.submit {
  position: relative;
  display: grid;
  place-items: center;
  width: 100%;
  height: 3rem;
  border-radius: 0.875rem;
  background: var(--color-accent);
  color: #fff;
  font-weight: 700;
  font-size: 1rem;
  box-shadow: 0 8px 20px -8px var(--color-accent);
  transition: width 420ms cubic-bezier(0.65, 0, 0.35, 1), border-radius 420ms ease, background-color 300ms ease, transform 300ms cubic-bezier(0.34, 1.6, 0.5, 1);
}
.submit:disabled.idle { opacity: 0.4; }
.submit:active.idle { transform: scale(0.98); }
.submit.loading, .submit.success, .submit.flipped { width: 3rem; border-radius: 9999px; }
.submit.success, .submit.flipped { background: var(--color-success); box-shadow: 0 8px 20px -8px var(--color-success); transform: scale(1.08); }
.spinner {
  width: 1.375rem;
  height: 1.375rem;
  border-radius: 9999px;
  border: 2.5px solid color-mix(in srgb, white 35%, transparent);
  border-top-color: #fff;
  animation: spin 700ms linear infinite;
}
@keyframes spin { to { transform: rotate(360deg); } }
.check { width: 1.5rem; height: 1.5rem; stroke-dasharray: 24; stroke-dashoffset: 24; animation: draw 380ms 80ms ease-out forwards; }
@keyframes draw { to { stroke-dashoffset: 0; } }

/* ── 紙花 ── */
.confetti {
  position: absolute;
  left: 50%;
  top: 50%;
  height: 10px;
  border-radius: 2px;
  opacity: 0;
  animation: confetti 1300ms cubic-bezier(0.2, 0.7, 0.3, 1) forwards;
}
@keyframes confetti {
  0%   { transform: translate(-50%, -50%) rotate(0) scale(0.4); opacity: 1; }
  70%  { opacity: 1; }
  100% { transform: translate(calc(-50% + var(--x)), calc(-50% + var(--y) + 60px)) rotate(var(--r)) scale(1); opacity: 0; }
}

@media (prefers-reduced-motion: reduce) {
  .orb, .shake, .confetti, .spinner { animation: none; }
  .flip-card, .submit, .field { transition: none; }
  .check { stroke-dashoffset: 0; animation: none; }
}
</style>
