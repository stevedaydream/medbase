export interface WidgetShift { code: string; bg: string; text: string }

export interface ScheduleWidgetSnapshot {
  month: string
  days: WidgetShift[]
  counts: { code: string; count: number }[]
}

export function scheduleWidgetSnapshot(month: string, days: WidgetShift[]): ScheduleWidgetSnapshot {
  const counts = new Map<string, number>()
  for (const { code } of days) {
    if (code) counts.set(code, (counts.get(code) ?? 0) + 1)
  }
  return { month, days, counts: Array.from(counts, ([code, count]) => ({ code, count })) }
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
