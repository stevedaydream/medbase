<script setup lang="ts">
import { androidUpdate, androidUpdateUrl, androidVersion, checkAndroidUpdate, isAndroidApp } from '../lib/androidUpdate'
import { ref, onMounted } from 'vue'
import PageHeader from '../components/PageHeader.vue'
import { session, logout } from '../lib/session'
import { data, refresh, pullRefresh, lastFetched, allowed, TABLES, TABLE_LABELS } from '../lib/data'
import { isAdmin, refreshAccess, saveMatrix, canSchedule } from '../lib/access'
import ShiftColorPicker from '../components/ShiftColorPicker.vue'
import { FEATURES, MATRIX_IDENTITIES, IDENTITY_LABELS, type AccessMatrix, type FeatureKey, type MatrixIdentity } from '@shared/mobileAccess'
import { usePullRefresh } from '../lib/pull'
import { themeMode, applyTheme, fmtTime, toast, saved, type ThemeMode } from '../lib/ui'
import ThemePicker from '../themes/ThemePicker.vue'
import { geminiKey, saveGeminiKey, geminiModel, geminiModels, saveGeminiModel, loadGeminiModels } from '../lib/gemini'
import { modelOptions } from '@shared/geminiModels'
import { linkCodeApi } from '../lib/api'
import { bioEnabled, bioAvailable, enableBio, disableBio, refreshBio, hasNativeBio } from '../lib/biometric'

const version = __APP_VERSION__

// ── Android App 檢查更新 ─────────────────────────────────────────
const checkingUpdate = ref(false)
async function checkUpdate() {
  checkingUpdate.value = true
  try {
    if (!await checkAndroidUpdate()) toast('已是最新版本')
  } catch {
    toast('無法檢查更新，請確認網路後再試')
  } finally {
    checkingUpdate.value = false
  }
}

// ── 生物辨識解鎖 ─────────────────────────────────────────────────
const bioSupported = ref(false)
const bioBusy = ref(false)
onMounted(async () => { refreshBio(session.user?.his); bioSupported.value = await bioAvailable() })
async function toggleBio() {
  if (!session.user || bioBusy.value) return
  if (bioEnabled.value) { disableBio(); toast('已關閉生物辨識解鎖'); return }
  bioBusy.value = true
  try {
    await enableBio(session.user.his, session.user.name)
    toast('已開啟：閒置上鎖時可用生物辨識解鎖')
  } catch (e) {
    toast((e as DOMException)?.name === 'NotAllowedError' ? '未完成生物辨識，尚未開啟' : `無法開啟：${(e as Error).message}`)
  } finally {
    bioBusy.value = false
  }
}

// ── LINE 通知（醫院群組助手 bot）──────────────────────────────────
const linking = ref(false)
const linkCode = ref('')
async function linkLine() {
  linking.value = true
  try {
    const r = await linkCodeApi()
    linkCode.value = r.code
    // 開啟與 bot 的聊天並預填「綁定 <碼>」，使用者按送出即可
    window.location.href = r.lineUrl
  } catch (e) {
    toast(`無法產生綁定碼：${(e as Error).message}`)
  } finally {
    linking.value = false
  }
}
async function copyLinkText() {
  try {
    await navigator.clipboard.writeText(`綁定 ${linkCode.value}`)
    toast('已複製，請貼到與「醫院群組助手」的聊天')
  } catch {
    toast('無法複製，請長按文字自行複製')
  }
}

const keyDraft = ref(geminiKey.value)
const showKey = ref(false)
// 模型清單（不寫死，向 Gemini 查詢）
const modelLoading = ref(false)
async function refreshModels(force: boolean) {
  if (!geminiKey.value) return
  modelLoading.value = true
  try {
    if (await loadGeminiModels(force)) toast('原本的模型已無法使用，改用自動（最新 Flash）')
    else if (force) toast(`已更新模型清單（${geminiModels.value.length} 個）`)
  } catch (e) {
    toast(`取得模型清單失敗：${(e as Error).message}`)
  } finally {
    modelLoading.value = false
  }
}
onMounted(() => { void refreshModels(false) })

function saveKey() {
  saveGeminiKey(keyDraft.value.trim())
  if (keyDraft.value.trim()) void refreshModels(true)
  saved(keyDraft.value.trim() ? '已儲存 Gemini 金鑰' : '已清除 Gemini 金鑰')
}

async function doRefresh() {
  await refresh({ force: true })
  toast(data.error ? `更新失敗：${data.error}` : data.offline ? '目前離線，無法更新' : '資料已更新')
}

// 設定頁下拉＝重新取得權限並全部重新下載
usePullRefresh(async () => { await refreshAccess().catch(() => null); return pullRefresh() })

// ── 功能權限（ADR-026，管理者）─────────────────────────────────────
const matrix = ref<AccessMatrix | null>(null)
const matrixError = ref('')
const savingMatrix = ref(false)
onMounted(async () => {
  if (!isAdmin()) return
  try { matrix.value = await refreshAccess() }
  catch (e) { matrixError.value = (e as Error).message }
})
function toggleFeature(id: MatrixIdentity, f: FeatureKey) {
  const m = matrix.value
  if (!m) return
  m[id] = m[id].includes(f) ? m[id].filter(x => x !== f) : [...m[id], f]
}
async function onSaveMatrix() {
  if (!matrix.value) return
  savingMatrix.value = true
  try {
    matrix.value = await saveMatrix(matrix.value)
    saved('已儲存：其他人下次開啟 App 或下拉更新時生效')
  } catch (e) {
    toast(`儲存失敗：${(e as Error).message}`)
  } finally {
    savingMatrix.value = false
  }
}

const confirmLogout = ref(false)
const THEMES: { key: ThemeMode; label: string }[] = [
  { key: 'system', label: '跟隨系統' }, { key: 'light', label: '淺色' }, { key: 'dark', label: '深色' },
]
</script>

<template>
  <div class="accent-indigo pad-tabbar">
    <PageHeader title="設定" back />
    <div class="p-4 space-y-4">

      <!-- 登入者 -->
      <section class="p-4 rounded-2xl bg-surface border border-hairline">
        <p class="text-xs font-bold text-muted mb-1">目前登入</p>
        <p class="text-lg font-bold text-fg">{{ session.user?.name }}</p>
        <p class="text-sm text-muted font-mono">HIS {{ session.user?.his }}</p>
        <p v-if="session.user?.access" class="text-xs text-muted mt-1">身分：{{ IDENTITY_LABELS[session.user.access.identity] }}{{ session.user.access.admin ? '・管理者' : '' }}</p>
        <p class="text-xs text-muted mt-1">{{ session.user?.personId ? `排班身分：${({ super: "super", scheduler: "排班者", employee: "員工" } as Record<string, string>)[session.user.role ?? ""] ?? "員工"}` : "不在排班名單中" }}</p>
        <button v-if="!confirmLogout" @click="confirmLogout = true" class="mt-3 w-full h-11 rounded-xl border border-danger/40 text-danger font-bold">登出</button>
        <div v-else class="mt-3 space-y-2">
          <p class="text-sm text-fg-secondary">登出會清除這支手機上的所有快取資料（Gemini 金鑰保留）。</p>
          <div class="flex gap-2">
            <button @click="confirmLogout = false" class="flex-1 h-11 rounded-xl bg-sunken border border-hairline font-bold">取消</button>
            <button @click="logout()" class="flex-1 h-11 rounded-xl bg-danger text-white font-bold">確定登出</button>
          </div>
        </div>
      </section>

      <!-- 生物辨識解鎖 -->
      <section class="p-4 rounded-2xl bg-surface border border-hairline space-y-2">
        <div class="flex items-center justify-between gap-3">
          <div>
            <p class="font-bold text-fg">生物辨識解鎖
              <span class="ml-1 text-xs font-bold" :class="bioEnabled ? 'text-success' : 'text-muted'">{{ bioEnabled ? '✓ 已開啟' : '未開啟' }}</span>
            </p>
            <p class="text-xs text-muted leading-relaxed">閒置 15 分鐘上鎖後，回到 App 會自動跳出 Face ID／指紋，不必再輸入密碼。只在這支手機上驗證，不會傳送你的指紋或臉部資料。iPhone 的主畫面 App 和 Safari 要各自開啟。</p>
          </div>
          <button @click="toggleBio" :disabled="bioBusy || (!bioSupported && !bioEnabled)"
            class="shrink-0 h-9 px-4 rounded-xl text-sm font-bold disabled:opacity-40"
            :class="bioEnabled ? 'bg-sunken border border-hairline text-fg' : 'bg-accent text-white'">
            {{ bioBusy ? '設定中…' : bioEnabled ? '關閉' : '開啟' }}
          </button>
        </div>
        <p v-if="!bioSupported && !bioEnabled" class="text-xs text-warning">{{ isAndroidApp && !hasNativeBio
          ? '目前的 Android App 版本不支援，請更新到 1.0.4 以上'
          : '這支手機或瀏覽器不支援（需要已設定 Face ID／指紋，iPhone 請從主畫面的 MedBase 開啟）' }}</p>
      </section>

      <!-- LINE 通知（醫院群組助手 bot） -->
      <section v-if="session.user?.his" class="p-4 rounded-2xl bg-surface border border-hairline space-y-2">
        <p class="font-bold text-fg">LINE 通知</p>
        <p class="text-xs text-muted leading-relaxed">綁定「醫院群組助手」後，可依你的 MedBase 權限在 LINE 查詢自費資料；有排班身分時，也可查詢「我的班」及接收換班私訊通知。綁定不會傳送你的密碼。</p>
        <button @click="linkLine" :disabled="linking" class="w-full h-11 rounded-xl bg-accent text-white font-bold disabled:opacity-40">
          {{ linking ? '產生綁定碼中…' : '綁定 LINE' }}
        </button>
        <div v-if="linkCode" class="text-xs text-muted space-y-1">
          <p>若沒有自動開啟 LINE，請複製下方文字傳給「醫院群組助手」（10 分鐘內有效）：</p>
          <button @click="copyLinkText" class="w-full p-2 rounded-lg bg-sunken border border-hairline font-mono text-left break-all text-fg-secondary">綁定 {{ linkCode }}</button>
        </div>
      </section>

      <!-- Android App 更新 -->
      <section v-if="isAndroidApp" class="p-4 rounded-2xl bg-surface border border-hairline space-y-3">
        <div class="flex items-center justify-between gap-3">
          <div>
            <p class="font-bold text-fg">Android App</p>
            <p class="text-xs text-muted">目前版本 {{ androidVersion || '1.0.2 或更早' }}</p>
          </div>
          <button @click="checkUpdate" :disabled="checkingUpdate" class="h-9 px-4 rounded-xl bg-accent text-white text-sm font-bold disabled:opacity-40">
            {{ checkingUpdate ? '檢查中…' : '檢查更新' }}
          </button>
        </div>
        <a v-if="androidUpdate" :href="androidUpdateUrl"
          class="flex h-11 items-center justify-center rounded-xl border border-accent text-sm font-bold text-accent">下載新版 {{ androidUpdate.version }}</a>
      </section>

      <!-- 資料更新 -->
      <section class="p-4 rounded-2xl bg-surface border border-hairline">
        <div class="flex items-center justify-between mb-2">
          <p class="font-bold text-fg">資料</p>
          <button @click="doRefresh" :disabled="data.refreshing" class="h-9 px-4 rounded-xl bg-accent text-white text-sm font-bold disabled:opacity-40">
            {{ data.refreshing ? '更新中…' : '立即更新' }}
          </button>
        </div>
        <p v-if="data.offline" class="text-xs text-warning mb-2">目前離線，顯示的是手機上的資料</p>
        <ul class="text-sm divide-y divide-hairline">
          <li v-for="t in [...TABLES, 'npDuty' as const].filter(allowed)" :key="t" class="flex justify-between py-1.5">
            <span class="text-fg-secondary">{{ TABLE_LABELS[t] }}</span>
            <span class="text-muted tabular-nums">{{ fmtTime(lastFetched(t)) }}</span>
          </li>
        </ul>
      </section>

      <!-- 功能權限（管理者） -->
      <section v-if="isAdmin()" class="p-4 rounded-2xl bg-surface border border-hairline space-y-3">
        <div>
          <p class="font-bold text-fg">功能權限</p>
          <p class="text-xs text-muted">身分依通訊錄職稱判斷；職稱不屬於這三種的人比照護理師。管理者一律看得到全部。班表依排班名單，不在這裡設定。</p>
        </div>
        <p v-if="matrixError" class="text-sm text-danger">{{ matrixError }}</p>
        <p v-else-if="!matrix" class="text-sm text-muted">載入中…</p>
        <template v-else>
          <table class="w-full text-sm">
            <thead>
              <tr class="text-xs text-muted">
                <th class="text-left font-bold py-1">功能</th>
                <th v-for="id in MATRIX_IDENTITIES" :key="id" class="font-bold w-16">{{ IDENTITY_LABELS[id] }}</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-hairline">
              <tr v-for="f in FEATURES" :key="f.key">
                <td class="py-2 text-fg-secondary">{{ f.label }}</td>
                <td v-for="id in MATRIX_IDENTITIES" :key="id" class="text-center">
                  <input type="checkbox" class="w-5 h-5 accent-[var(--color-accent)]" :checked="matrix[id].includes(f.key)" @change="toggleFeature(id, f.key)" />
                </td>
              </tr>
            </tbody>
          </table>
          <button @click="onSaveMatrix" :disabled="savingMatrix" class="w-full h-11 rounded-xl bg-accent text-white font-bold disabled:opacity-40">
            {{ savingMatrix ? '儲存中…' : '儲存功能權限' }}
          </button>
        </template>
      </section>

      <!-- Gemini 金鑰 -->
      <section class="p-4 rounded-2xl bg-surface border border-hairline space-y-3">
        <p class="font-bold text-fg">Gemini API 金鑰</p>
        <p class="text-sm text-fg-secondary">病例討論、公假心得用 Google Gemini 整理內容。金鑰只存在這支手機，由手機直接呼叫 Gemini，不經過 MedBase 伺服器。</p>
        <div class="flex gap-2">
          <input v-model="keyDraft" :type="showKey ? 'text' : 'password'" placeholder="AIza…" autocomplete="off"
            class="flex-1 min-w-0 h-11 px-3 rounded-xl bg-sunken border border-hairline font-mono text-sm outline-none focus:border-accent/60" />
          <button @click="showKey = !showKey" class="h-11 px-3 rounded-xl bg-sunken border border-hairline text-sm">{{ showKey ? '隱藏' : '顯示' }}</button>
        </div>
        <button @click="saveKey" class="w-full h-11 rounded-xl bg-accent text-white font-bold">儲存金鑰</button>
        <div v-if="geminiKey" class="flex items-center gap-2">
          <span class="text-sm text-fg-secondary shrink-0">模型</span>
          <select :value="geminiModel" class="flex-1 min-w-0 h-11 px-2 rounded-xl bg-sunken border border-hairline text-sm"
            @change="saveGeminiModel(($event.target as HTMLSelectElement).value)">
            <option v-for="m in modelOptions(geminiModels, geminiModel)" :key="m.id" :value="m.id">{{ m.label }}</option>
          </select>
          <button @click="refreshModels(true)" :disabled="modelLoading" class="h-11 px-3 rounded-xl bg-sunken border border-hairline text-sm disabled:opacity-40"
            aria-label="重新查詢模型">{{ modelLoading ? '…' : '↻' }}</button>
        </div>
        <details class="rounded-xl bg-sunken border border-hairline">
          <summary class="px-3 py-2.5 text-sm font-bold text-accent">如何申請 Gemini 金鑰（免費）</summary>
          <ol class="px-4 pb-3 space-y-2 text-sm text-fg-secondary list-decimal list-inside leading-relaxed">
            <li>用 Google 帳號開啟
              <a href="https://aistudio.google.com/app/apikey" target="_blank" rel="noopener" class="text-accent underline">Google AI Studio 金鑰頁</a>。</li>
            <li>第一次使用會出現服務條款，勾選同意後按「繼續」。</li>
            <li>按「建立 API 金鑰」（Create API key）。</li>
            <li>若詢問專案，選「在新專案中建立」（Create API key in new project）。</li>
            <li>畫面出現一串以 <span class="font-mono">AIza</span> 開頭的金鑰，按「複製」。</li>
            <li>回到這裡貼到上方欄位，按「儲存金鑰」。</li>
          </ol>
          <p class="px-4 pb-3 text-xs text-muted leading-relaxed">免費方案有每日用量上限，一般個人使用足夠。金鑰等同密碼，請勿分享；若外流，可回到同一頁面刪除並重新建立。</p>
        </details>
      </section>

      <!-- 班表顏色（排班名單內的人） -->
      <ShiftColorPicker v-if="session.token && canSchedule()" :key="session.generation" />

      <!-- 外觀 -->
      <section class="p-4 rounded-2xl bg-surface border border-hairline">
        <p class="font-bold text-fg mb-2">外觀</p>
        <div class="grid grid-cols-3 gap-1 rounded-xl bg-sunken p-1 text-sm font-bold">
          <button v-for="t in THEMES" :key="t.key" @click="applyTheme(t.key)" class="h-9 rounded-lg"
            :class="themeMode === t.key ? 'bg-surface text-accent shadow-sm' : 'text-muted'">{{ t.label }}</button>
        </div>
        <ThemePicker />
      </section>

      <p class="text-center text-xs text-muted">MedBase Mobile v{{ version }}</p>
    </div>
  </div>
</template>
