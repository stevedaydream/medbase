import test from 'node:test'
import assert from 'node:assert/strict'
import { widgetCalendarDay } from '../src/lib/widgetCalendar.ts'
import { scheduleWidgetSnapshot } from '../src/lib/scheduleWidget.ts'

test('lunar days include the name of a leap month on its first day', () => {
  assert.equal(widgetCalendarDay(2026, 2, 17).lunar, '正月')
  assert.equal(widgetCalendarDay(2025, 7, 25).lunar, '閏六月')
  assert.equal(widgetCalendarDay(2025, 7, 26).lunar, '初二')
})

test('winter solstice is a solar term and the reminder only applies that day', () => {
  assert.equal(widgetCalendarDay(2026, 12, 21).reminder, '')
  assert.equal(widgetCalendarDay(2026, 12, 22).reminder, '冬至・吃湯圓')
  assert.equal(widgetCalendarDay(2026, 12, 23).reminder, '')
  assert.equal(widgetCalendarDay(2024, 12, 21).reminder, '冬至・吃湯圓')
})

test('lunar customs and Western observances use separate calendars', () => {
  assert.match(widgetCalendarDay(2026, 3, 3).reminder, /元宵/)
  assert.match(widgetCalendarDay(2026, 6, 19).reminder, /端午/)
  assert.match(widgetCalendarDay(2026, 9, 25).reminder, /中秋/)
  assert.equal(widgetCalendarDay(2026, 12, 25).observance, '聖誕')
  assert.equal(widgetCalendarDay(2026, 12, 25).reminder, '聖誕節')
})

test('widget holiday metadata does not affect shift counts or hours', () => {
  const days = [
    { code: 'D', bg: '#bfdbfe', text: '#1e3a8a', mark: { label: '行憲', red: true }, reminder: '聖誕節' },
    { code: 'D', bg: '#bfdbfe', text: '#1e3a8a' },
    { code: '', bg: '#e5e7eb', text: '#374151', reminder: '冬至・吃湯圓' },
  ]
  const snapshot = scheduleWidgetSnapshot('202612', days, 24)
  assert.deepEqual(snapshot.counts, [{ code: 'D', count: 2 }])
  assert.equal(snapshot.hours, 24)
  assert.deepEqual(snapshot.days[0].mark, { label: '行憲', red: true })
})
