import { ref } from 'vue'
import { gas, ApiError } from './api'
import { catActive } from '../themes/registry'
import { isHexColor, colorOf, type ShiftColorPrefs } from '@shared/sched/palette'
import type { ShiftDef } from '@shared/sched/types'

/**
 * 個人自選班表顏色：跟著帳號存雲端（GAS prefs），手機另存一份供離線顯示。
 * 有自選就用自選，否則用單位班別設定的顏色。
 */
const KEY = 'mb_shift_colors'

function read(): ShiftColorPrefs {
  try { return JSON.parse(localStorage.getItem(KEY) ?? '{}') ?? {} } catch { return {} }
}

export const myColors = ref<ShiftColorPrefs>(read())

function persist() {
  localStorage.setItem(KEY, JSON.stringify(myColors.value))
}

/** 向雲端取得自己的顏色（離線沿用手機上的） */
export async function loadMyColors(): Promise<void> {
  try {
    const r = await gas<{ prefs: { colors?: ShiftColorPrefs } | null }>('mobileGetPrefs')
    myColors.value = r.prefs?.colors ?? {}
    persist()
  } catch (e) {
    if (!(e instanceof ApiError)) throw e
  }
}

export async function saveMyColors(colors: ShiftColorPrefs): Promise<void> {
  const r = await gas<{ error?: string }>('mobileSetPrefs', { prefs: { colors } }) as { ok: boolean; error?: string }
  if (r.ok === false) throw new Error(r.error ?? '儲存失敗')
  myColors.value = colors
  persist()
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
