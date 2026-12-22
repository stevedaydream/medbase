import { computed, ref } from 'vue'
import { platform } from './install'
import { hasScheduleWidget } from './scheduleWidget'
import { installedVersion, isNewer, updateUrl } from './androidRelease'

/** Android 原生 App 檢查更新：開 App、回到 App 時檢查，設定頁可手動檢查 */
export const androidVersion = installedVersion(navigator.userAgent)
export const isAndroidApp = !!androidVersion || (platform === 'android' && hasScheduleWidget())

const SNOOZE_KEY = 'android_update_snooze' // 不用 mb_ 開頭：登出後仍保留
const SNOOZE_MS = 3 * 24 * 60 * 60 * 1000
const CHECK_EVERY_MS = 60 * 60 * 1000

export const androidUpdate = ref<{ version: string; notes: string } | null>(null)
export const androidUpdateUrl = computed(() => androidUpdate.value ? updateUrl(androidUpdate.value.version, androidVersion) : '')
export const updatePrompt = ref(false)

let lastCheck = 0
/** 回傳是否有新版；連不上時丟出錯誤 */
export async function checkAndroidUpdate(): Promise<boolean> {
  const res = await fetch('/downloads/android.json', { cache: 'no-store' })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  const latest = await res.json() as { version?: unknown; notes?: unknown }
  if (typeof latest.version !== 'string' || !/^\d+(\.\d+)*$/.test(latest.version)) throw new Error('版本資料格式錯誤')
  lastCheck = Date.now()
  androidUpdate.value = isNewer(latest.version, androidVersion)
    ? { version: latest.version, notes: typeof latest.notes === 'string' ? latest.notes : '' } : null
  if (!androidUpdate.value) updatePrompt.value = false
  return !!androidUpdate.value
}

function snoozed(version: string) {
  const [skipped, at] = (localStorage.getItem(SNOOZE_KEY) ?? '').split('|')
  return skipped === version && Date.now() - Number(at) < SNOOZE_MS
}

/** 關閉提示；同一版 3 天內不再主動跳出 */
export function snoozeUpdate() {
  if (androidUpdate.value) localStorage.setItem(SNOOZE_KEY, `${androidUpdate.value.version}|${Date.now()}`)
  updatePrompt.value = false
}

async function autoCheck() {
  if (document.visibilityState !== 'visible' || Date.now() - lastCheck < CHECK_EVERY_MS) return
  try {
    if (await checkAndroidUpdate() && !snoozed(androidUpdate.value!.version)) updatePrompt.value = true
  } catch { /* 離線時下次開啟再檢查 */ }
}

export function installAndroidUpdateWatch() {
  if (!isAndroidApp) return
  document.addEventListener('visibilitychange', () => void autoCheck())
  void autoCheck()
}
