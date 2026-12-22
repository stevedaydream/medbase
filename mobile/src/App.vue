<script setup lang="ts">
import { ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import TabBar from './components/TabBar.vue'
import AndroidUpdatePrompt from './components/AndroidUpdatePrompt.vue'
import { session, unlock, unlockVerified, logout } from './lib/session'
import { bioEnabled, refreshBio, verifyBio } from './lib/biometric'
import { loadCache, refresh, data } from './lib/data'
import { refreshAccess, routeAllowed } from './lib/access'
import { sched, syncSchedDocs } from './lib/sched'
import { computed, onMounted, onUnmounted } from 'vue'
import { savedToast, toastMsg, toast, installLongPressFullText } from './lib/ui'
import { companion, protectedPage, catActive, fx, pack } from './themes/registry'
import { autoEnsureMonths } from './lib/schedOps'
import { installAndroidUpdateWatch, updatePrompt } from './lib/androidUpdate'
import { installPullRefresh, pullDistance, pulling, PULL_THRESHOLD } from './lib/pull'

installPullRefresh()
installLongPressFullText()
installAndroidUpdateWatch()

const route = useRoute()
const showCompanion = computed(() => !!companion.value && !!session.user && route.path !== '/login')
const router = useRouter()
const mist = ref(0)
let backwards = false
let position = history.state?.position ?? 0
watch(() => route.path, (path, old) => {
  const next = history.state?.position ?? position
  backwards = next < position
  position = next
  protectedPage.value = /^\/emergency\/?$/i.test(path) || session.locked
  if (old && !/^\/emergency\/?$/i.test(old) && catActive.value && fx.value !== 'off') mist.value++
  else mist.value = 0
}, { immediate: true, flush: 'sync' })
watch(() => session.locked, locked => {
  protectedPage.value = locked || /^\/emergency\/?$/i.test(route.path)
  mist.value = 0
}, { flush: 'sync' })

// 登入後：先顯示手機快取，再取得最新權限（ADR-026）後背景更新（ADR-013）
watch(() => session.user?.his, (his) => {
  if (his) { loadCache().then(() => refreshAccess().catch(() => null)).then(() => refresh()); void syncSchedDocs() }
  // 等初始導覽完成再判斷，公開頁（/install）不導去登入
  else void router.isReady().then(() => { if (!session.user && !route.meta.public) router.replace('/login') })
}, { immediate: true })

// 權限被收回時離開目前頁面
watch(() => session.user?.access, () => { if (session.user && !routeAllowed(route.path)) router.replace('/') })

// 排班者每次同步成功後自動維持開放範圍（ADR-020）
watch(() => sched.lastSyncAt, () => { void autoEnsureMonths().catch(e => toast(`自動維持月份失敗：${(e as Error).message}`)) })

// 離線橫條：瀏覽器離線或最近一次連線失敗時一直顯示，附資料時間
const netOnline = ref(navigator.onLine)
const onNet = () => { netOnline.value = navigator.onLine; if (netOnline.value && session.user) { refresh(); void syncSchedDocs() } }
onMounted(() => { window.addEventListener('online', onNet); window.addEventListener('offline', onNet) })
onUnmounted(() => { window.removeEventListener('online', onNet); window.removeEventListener('offline', onNet) })
const offline = computed(() => !!session.user && (!netOnline.value || data.offline || sched.offline))
const dataTime = computed(() => {
  const times = [sched.lastSyncAt, ...Object.values(data.meta).map(m => m.fetchedAt)].filter(Boolean).sort()
  const t = times[times.length - 1]
  if (!t) return ''
  const d = new Date(t)
  return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
})

// 閒置上鎖：只要輸入密碼（本機比對，離線也可）
const pw = ref('')
const unlockError = ref('')
async function doUnlock() {
  unlockError.value = ''
  if (await unlock(pw.value)) { pw.value = ''; refresh() }
  else unlockError.value = '密碼錯誤'
}

// 生物辨識解鎖（設定頁開啟後）：上鎖或回到 App 時自動跳出 Face ID／指紋；
// 系統不允許自動跳出（iOS 有時要求先點一下）或使用者取消時，留下按鈕和密碼
watch(() => session.user?.his, his => refreshBio(his), { immediate: true })
const bioBusy = ref(false)
let bioEndedAt = 0
async function doBioUnlock(auto = false) {
  if (!session.user || bioBusy.value) return
  unlockError.value = ''
  bioBusy.value = true
  try {
    if (await verifyBio(session.user.his)) { unlockVerified(); pw.value = ''; refresh() }
    else unlockError.value = '生物辨識未通過，請改用密碼'
  } catch (e) {
    // 使用者取消、逾時或系統要求先點擊都是 NotAllowedError：不當錯誤，留在鎖定畫面
    if ((e as DOMException)?.name !== 'NotAllowedError' && !auto) unlockError.value = '無法使用生物辨識，請改用密碼'
  } finally {
    bioEndedAt = Date.now()
    bioBusy.value = false
  }
}
function autoBio() {
  // 系統的螢幕鎖畫面關閉也會觸發「回到 App」：剛取消就不要馬上再跳一次
  if (Date.now() - bioEndedAt < 1500) return
  if (session.user && session.locked && bioEnabled.value && document.visibilityState === 'visible') void doBioUnlock(true)
}
// 剛上鎖（含開 App 時判定已閒置）→ 自動跳一次
watch(() => session.user && session.locked && bioEnabled.value, on => { if (on) setTimeout(autoBio, 300) }, { immediate: true })
// 鎖著的時候切回 App → 再自動跳一次
const onVisible = () => { if (document.visibilityState === 'visible') setTimeout(autoBio, 300) }
onMounted(() => document.addEventListener('visibilitychange', onVisible))
onUnmounted(() => document.removeEventListener('visibilitychange', onVisible))
</script>

<template>
  <div class="min-h-full bg-sunken text-fg" :class="[route.path === '/' ? 'accent-indigo' : 'accent-cyan', { 'with-companion': showCompanion, 'cat-paper': catActive && route.path !== '/schedule' }]">
    <div v-if="offline" data-no-pull class="sticky top-0 z-[60] px-4 py-1.5 bg-warning text-white text-xs font-bold text-center safe-top">
      目前離線{{ dataTime ? `（資料時間 ${dataTime}）` : '' }}
    </div>
    <RouterView />
    <div v-if="mist && catActive && fx!=='off'" :key="mist" class="cat-mist" aria-hidden="true"
      :class="{ reverse:backwards, simple:fx==='lite' }" @animationend.self="mist=0">
      <i v-if="fx==='full'" />
    </div>
    <TabBar v-if="session.user && route.path !== '/login'" :show-companion="showCompanion" />

    <!-- Android 新版提示：急救頁與上鎖時不打擾 -->
    <AndroidUpdatePrompt v-if="updatePrompt && !protectedPage" />

    <!-- 閒置上鎖 -->
    <div v-if="session.user && session.locked" data-no-pull class="fixed inset-0 z-[100] bg-sunken flex items-center justify-center p-6">
      <form @submit.prevent="doUnlock" class="w-full max-w-xs bg-surface border border-hairline rounded-2xl p-6 space-y-4 shadow-xl">
        <div class="text-center">
          <div class="text-3xl">🔒</div>
          <p class="mt-2 font-bold text-fg">{{ session.user.name }}</p>
          <p class="text-xs text-muted font-mono">HIS {{ session.user.his }}</p>
          <p class="mt-2 text-sm text-fg-secondary">閒置超過 15 分鐘，請{{ bioEnabled ? '用生物辨識或' : '' }}輸入 HIS 密碼解鎖</p>
        </div>
        <button v-if="bioEnabled" type="button" @click="doBioUnlock()" :disabled="bioBusy"
          class="w-full h-12 rounded-xl bg-accent text-white font-bold disabled:opacity-40">
          {{ bioBusy ? '驗證中…' : '用 Face ID／指紋解鎖' }}
        </button>
        <input v-model="pw" type="password" autocomplete="current-password" :autofocus="!bioEnabled" :placeholder="bioEnabled ? '或輸入 HIS 密碼' : ''"
          class="w-full h-12 px-4 rounded-xl bg-sunken border border-hairline text-base text-fg outline-none focus:border-accent/60" />
        <p v-if="unlockError" class="text-sm text-danger font-bold">{{ unlockError }}</p>
        <button type="submit" :disabled="!pw" class="w-full h-12 rounded-xl font-bold disabled:opacity-40"
          :class="bioEnabled ? 'bg-sunken border border-hairline text-fg' : 'bg-accent text-white'">以密碼解鎖</button>
        <button type="button" @click="logout()" class="w-full text-sm text-muted">改用其他帳號登入</button>
      </form>
    </div>

    <!-- 下拉更新 -->
    <div v-if="pullDistance > 0" class="fixed left-1/2 z-[90] -translate-x-1/2 pointer-events-none"
      :style="{ top: `calc(var(--safe-t) + ${pullDistance - 36}px)` }">
      <component v-if="catActive && fx==='full'" :is="pack?.Pull" :busy="pulling" :distance="pullDistance / PULL_THRESHOLD" />
      <div v-else class="w-9 h-9 rounded-full bg-surface border border-hairline shadow-lg flex items-center justify-center text-accent text-lg"
        :class="{ 'animate-spin': pulling && (!catActive || fx!=='off') }"
        :style="pulling || (catActive && fx==='off') ? {} : { transform: `rotate(${pullDistance / PULL_THRESHOLD * 270}deg)`, opacity: Math.min(1, pullDistance / PULL_THRESHOLD) }">↻</div>
    </div>

    <!-- 提示 -->
    <Transition name="toast">
      <div v-if="toastMsg" :class="{ 'cat-saved': savedToast && catActive && fx==='full' }" class="fixed left-1/2 -translate-x-1/2 z-[110] max-w-[90vw] px-4 py-2.5 rounded-xl bg-fg text-sunken text-sm font-bold shadow-xl"
        :style="{ bottom: 'calc(var(--tabbar-h) + var(--search-h) + var(--safe-b) + 1rem)' }">
        {{ toastMsg }}
      </div>
    </Transition>
  </div>
</template>

<style>
.toast-enter-active, .toast-leave-active { transition: opacity .2s, transform .2s; }
.toast-enter-from, .toast-leave-to { opacity: 0; transform: translate(-50%, 8px); }
</style>
