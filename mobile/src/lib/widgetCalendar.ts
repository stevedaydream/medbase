import { Solar } from 'lunar-typescript'

const western: Record<string, { label: string; title: string }> = {
  '2/14': { label: '情人', title: '西洋情人節' },
  '10/31': { label: '萬聖', title: '萬聖夜・不給糖就搗蛋' },
  '12/24': { label: '平安', title: '平安夜' },
  '12/25': { label: '聖誕', title: '聖誕節' },
}

const traditions: Record<string, string> = {
  '1/15': '元宵節・吃元宵、提燈籠',
  '5/5': '端午節・吃粽子',
  '8/15': '中秋節・吃月餅、賞月',
}

export function widgetCalendarDay(year: number, month: number, day: number) {
  const lunar = Solar.fromYmd(year, month, day).getLunar()
  const lunarMonth = lunar.getMonth()
  const lunarDay = lunar.getDay()
  const lunarLabel = lunarDay === 1
    ? lunar.getMonthInChinese().replace('闰', '閏').replace('冬', '十一').replace('腊', '十二') + '月'
    : lunar.getDayInChinese()
  const custom = lunar.getJieQi() === '冬至'
    ? '冬至・吃湯圓'
    : lunar.getFestivals().includes('除夕') ? '除夕・圍爐吃年夜飯' : traditions[`${lunarMonth}/${lunarDay}`]
  const observance = western[`${month}/${day}`]
  return {
    lunar: lunarLabel,
    observance: observance?.label,
    reminder: [custom, observance?.title].filter(Boolean).join(' · '),
  }
}
