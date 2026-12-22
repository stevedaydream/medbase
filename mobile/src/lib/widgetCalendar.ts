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

// lunar-typescript 的節氣與宜忌只有簡體；這裡只列兩者會用到的字。
const simplified = '惊蛰谷满种处进殓谢启钻坟斋动纳订车庙归宁学医竖盖门丧开会亲机涂馀无挂补渔饰墙养厕发针货财词讼结网雇佣习艺筑马问断蚁帐经络扫绘坏诸仓寿产猎桥'
const traditional = '驚蟄穀滿種處進殮謝啟鑽墳齋動納訂車廟歸寧學醫豎蓋門喪開會親機塗餘無掛補漁飾牆養廁髮針貨財詞訟結網僱傭習藝築馬問斷蟻帳經絡掃繪壞諸倉壽產獵橋'
const toTraditional = (text: string) => Array.from(text, char => {
  const i = simplified.indexOf(char)
  return i < 0 ? char : traditional[i]
}).join('')

/** 小工具一行放得下的項目；「餘事勿取」「諸事不宜」會改變整行意思，一定保留並放在最前面 */
function almanac(items: string[]) {
  const all = items.map(toTraditional).filter(item => item !== '無')
  const overall = all.filter(item => ['餘事勿取', '諸事不宜'].includes(item))
  return [...overall, ...all.filter(item => !overall.includes(item))].slice(0, 8).join(' ')
}

export function widgetCalendarDay(year: number, month: number, day: number) {
  const lunar = Solar.fromYmd(year, month, day).getLunar()
  const lunarMonth = lunar.getMonth()
  const lunarDay = lunar.getDay()
  const lunarLabel = lunarDay === 1
    ? lunar.getMonthInChinese().replace('闰', '閏').replace('冬', '十一').replace('腊', '十二') + '月'
    : lunar.getDayInChinese()
  const solarTerm = toTraditional(lunar.getJieQi())
  const custom = solarTerm === '冬至'
    ? '冬至・吃湯圓'
    : lunar.getFestivals().includes('除夕') ? '除夕・圍爐吃年夜飯' : traditions[`${lunarMonth}/${lunarDay}`]
  const observance = western[`${month}/${day}`]
  return {
    /** 節氣當天以節氣取代農曆日期 */
    lunar: solarTerm || lunarLabel,
    observance: observance?.label,
    reminder: [custom, observance?.title].filter(Boolean).join(' · '),
    good: almanac(lunar.getDayYi()),
    bad: almanac(lunar.getDayJi()),
  }
}
