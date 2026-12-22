export interface WidgetShift {
  code: string
  bg: string
  text: string
  lunar?: string
  reminder?: string
  /** 農民曆宜、忌 */
  good?: string
  bad?: string
  mark?: { label: string; red: boolean }
}

export interface ScheduleWidgetSnapshot {
  month: string
  days: WidgetShift[]
  counts: { code: string; count: number }[]
  hours: number
}

export function scheduleWidgetSnapshot(month: string, days: WidgetShift[], hours: number): ScheduleWidgetSnapshot {
  const counts = new Map<string, number>()
  for (const { code } of days) {
    if (code) counts.set(code, (counts.get(code) ?? 0) + 1)
  }
  return { month, days, counts: Array.from(counts, ([code, count]) => ({ code, count })), hours }
}

type BridgeWindow = Window & {
  medbaseScheduleWidget?: { postMessage: (message: string) => void }
  webkit?: { messageHandlers?: { medbaseScheduleWidget?: { postMessage: (message: string) => void } } }
}

function bridge() {
  const native = window as BridgeWindow
  return native.medbaseScheduleWidget ?? native.webkit?.messageHandlers?.medbaseScheduleWidget
}

export const hasScheduleWidget = () => !!bridge()

export function sendScheduleWidget(snapshot: ScheduleWidgetSnapshot | null) {
  bridge()?.postMessage(JSON.stringify(snapshot))
}

/** 當月以外的月份；snapshot 為 null 時移除該月。格式與當月不同，舊版 App 會直接忽略。 */
export function sendOtherWidgetMonth(month: string, snapshot: ScheduleWidgetSnapshot | null) {
  bridge()?.postMessage(JSON.stringify({ otherMonth: month, snapshot }))
}

/** 小工具可切換的其他月份：前 3 個月到後 2 個月（範圍與 Android ScheduleWidget 一致） */
export function otherWidgetMonths(current: string): string[] {
  const year = Number(current.slice(0, 4)), month = Number(current.slice(4))
  return [-3, -2, -1, 1, 2].map(offset => {
    const date = new Date(year, month - 1 + offset, 1)
    return `${date.getFullYear()}${String(date.getMonth() + 1).padStart(2, '0')}`
  })
}
