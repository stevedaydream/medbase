import { computed, ref, shallowRef, watchEffect } from 'vue'
import { themeMode } from '../lib/ui'

export interface Companion { visit(target: HTMLElement): void }
export const skins = [{id:'default', name:'預設'}, {id:'cat', name:'喵咪'}] as const
export type Skin = typeof skins[number]['id']
export type Level = 'full' | 'lite' | 'off'
const readLevel = (key: string): Level => {
  const value = localStorage.getItem(key)
  return value === 'lite' || value === 'off' ? value : 'full'
}
export const skin = ref<Skin>('default')
export const effects = ref(readLevel('mb_fx'))
export const decor = ref(readLevel('mb_decor'))
export const largeText = ref(localStorage.getItem('mb_large') === '1')
export const playful = ref(localStorage.getItem('mb_playful') !== '0')
export const protectedPage = ref(location.pathname === '/emergency')
const reduced = matchMedia('(prefers-reduced-motion: reduce)')
const night = matchMedia('(prefers-color-scheme: dark)')
export const reduceMotion = ref(reduced.matches)
const systemDark = ref(night.matches)
reduced.onchange = () => { reduceMotion.value = reduced.matches }
night.onchange = () => { systemDark.value = night.matches }
export const dark = computed(() => themeMode.value === 'dark' || (themeMode.value === 'system' && systemDark.value))
export const fx = computed(() => reduceMotion.value ? 'off' : effects.value)
export const pack = shallowRef<typeof import('./cat/pack')>()
export const catActive = computed(() => skin.value === 'cat' && !protectedPage.value && !!pack.value)
export const companion = computed(() => catActive.value && decor.value !== 'off' ? pack.value?.TabCat : null)
export const loadError = ref('')
export const cached = ref(false)
let request = 0
let cacheRequest = 0

// 只有選取或預覽時才載入。快取清單由建置產生，僅包含主題靜態檔案。
export async function cacheStatus(download = false) {
  if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return
  const check = ++cacheRequest
  try {
    const registration = await navigator.serviceWorker.ready
    const channel = new MessageChannel()
    channel.port1.onmessage = event => {
      if (check === cacheRequest) cached.value = event.data === true
      channel.port1.close()
    }
    registration.active?.postMessage({ type: download ? 'cache-cat' : 'check-cat' }, [channel.port2])
  } catch { cached.value = false }
}
export async function loadCat() {
  loadError.value = ''
  try {
    pack.value ??= await import('./cat/pack')
    void cacheStatus(true)
    return true
  } catch {
    loadError.value = '喵咪主題尚未下載完成，請連線後重新載入。'
    return false
  }
}
export async function chooseSkin(id: Skin, save = true) {
  const current = ++request
  if (id === 'cat' && !await loadCat()) return
  if (current !== request) return
  skin.value = id
  if (save) localStorage.setItem('mb_skin', id)
}
export function installAppearance() {
  const root = document.documentElement
  const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')
  const restoring = ref(localStorage.getItem('mb_skin') === 'cat')
  if (restoring.value) void chooseSkin('cat', false).finally(() => { restoring.value = false })
  navigator.serviceWorker?.addEventListener('controllerchange', () => { if (pack.value) void cacheStatus(true) })
  watchEffect(() => {
    const show = catActive.value || (restoring.value && !protectedPage.value)
    root.dataset.skin = show ? 'cat' : 'default'
    root.dataset.tone = dark.value ? 'dark' : 'light'
    root.dataset.fx = catActive.value ? fx.value : 'system'
    root.dataset.decor = decor.value
    root.classList.toggle('large-mobile', largeText.value && !protectedPage.value)
    if (meta) meta.content = show ? (dark.value ? '#23233e' : '#fff8e9') : (dark.value ? '#131720' : '#f8fafc')
    if (!restoring.value || protectedPage.value) root.style.backgroundColor = ''
  })
  watchEffect(() => {
    localStorage.setItem('mb_fx', effects.value)
    localStorage.setItem('mb_decor', decor.value)
    localStorage.setItem('mb_large', largeText.value ? '1' : '0')
    localStorage.setItem('mb_playful', playful.value ? '1' : '0')
  })
}

// 各裝置獨立抽籤，重開頁面仍維持同一天的時段安排。
let salt: number | undefined
export function dailySlot(count: number, now = new Date()) {
  if (salt === undefined) {
    salt = Number(localStorage.getItem('mb_skin_seed')) || Math.floor(Math.random() * 0x7fffffff) + 1
    localStorage.setItem('mb_skin_seed', String(salt))
  }
  let seed = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) / 86400000
  seed ^= salt
  seed = Math.imul(seed ^ (seed >>> 8), 0x45d9f3b)
  const order = Array.from({ length: count }, (_, i) => i)
  for (let i = count - 1; i > 0; i--) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    const j = Math.floor(seed / 4294967296 * (i + 1))
    ;[order[i], order[j]] = [order[j], order[i]]
  }
  return order[Math.floor(now.getHours() * count / 24)]
}
