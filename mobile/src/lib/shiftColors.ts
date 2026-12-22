import { computed, shallowRef } from 'vue'
import { gas, ApiError } from './api'
import { session } from './session'
import { catActive } from '../themes/registry'
import { isHexColor, colorOf, type ShiftColorPrefs } from '@shared/sched/palette'
import type { ShiftDef } from '@shared/sched/types'

/**
 * 個人自選班表顏色：跟著帳號存雲端（GAS prefs），手機另存一份供離線顯示。
 * 有自選就用自選，否則用單位班別設定的顏色。
 */
const account = computed(() => session.token ? session.user?.his : undefined)
const cacheKey = (his: string) => `mb_shift_colors:${encodeURIComponent(his)}`

function read(his: string): ShiftColorPrefs {
  try { return JSON.parse(localStorage.getItem(cacheKey(his)) ?? '{}') ?? {} } catch { return {} }
}

const current = shallowRef<{ generation: number; his: string; colors: ShiftColorPrefs }>()
export const myColors = computed<ShiftColorPrefs>(() => {
  const his = account.value
  if (!his) return {}
  if (current.value?.generation === session.generation && current.value.his === his) return current.value.colors
  return read(his)
})

function persist(generation: number, his: string, colors: ShiftColorPrefs) {
  if (session.generation !== generation || account.value !== his) return
  current.value = { generation, his, colors }
  localStorage.setItem(cacheKey(his), JSON.stringify(colors))
}

let loadId = 0
let savingGeneration: number | undefined

/** 向雲端取得自己的顏色（離線沿用手機上的） */
export async function loadMyColors(): Promise<void> {
  const his = account.value
  const generation = session.generation
  if (!his || savingGeneration === generation) return
  const id = ++loadId
  try {
    const r = await gas<{ prefs: { colors?: ShiftColorPrefs } | null }>('mobileGetPrefs')
    if (id === loadId) persist(generation, his, r.prefs?.colors ?? {})
  } catch (e) {
    if (!(e instanceof ApiError)) throw e
  }
}

export async function saveMyColors(colors: ShiftColorPrefs): Promise<void> {
  const his = account.value
  const generation = session.generation
  if (!his) throw new ApiError('AUTH', '請先登入')
  if (savingGeneration === generation) throw new Error('正在儲存班表顏色')
  savingGeneration = generation
  loadId++
  try {
    await gas('mobileSetPrefs', { prefs: { colors } })
    persist(generation, his, colors)
  } finally {
    if (savingGeneration === generation) savingGeneration = undefined
  }
}

// 只修正顯示用前景色，不改使用者儲存的色票。
export function readableShift(color: { bg: string; text: string }) {
  if (!catActive.value || !isHexColor(color.bg)) return color
  const luminance = (hex: string) => [1, 3, 5].reduce((sum, i, channel) => {
    const s = parseInt(hex.slice(i, i + 2), 16) / 255
    return sum + [0.2126, 0.7152, 0.0722][channel] * (s <= .04045 ? s/12.92 : ((s+.055)/1.055)**2.4)
  }, 0)
  const bg = luminance(color.bg)
  if (isHexColor(color.text)) {
    const fg = luminance(color.text)
    if ((Math.max(bg,fg)+.05)/(Math.min(bg,fg)+.05) >= 4.5) return color
  }
  return { bg: color.bg, text: bg > .179 ? '#000000' : '#ffffff' }
}

/** 班別的顯示顏色；不是班別（例如勿休、勿值）回傳 null */
export function shiftColor(code: string | null | undefined, shifts: ShiftDef[]): { bg: string; text: string } | null {
  if (!code) return null
  const own = myColors.value[code]
  if (own) return readableShift(own)
  const s = shifts.find(x => x.code === code)
  return s ? colorOf(s.color) : null
}
