import { gas } from './api'
import { sched, doc, writeLocalDoc, syncSchedDocs, isStaff, setActiveGroup } from './sched'
import {
  opStartMonth, opPublish, opRevert, opCreateSwap, opDeleteSwap, opSettleDebt, opEditCells, lockDecision,
  opAddPrefillSwap, opRemovePrefillSwap, opReopen, reopenLoss as sharedReopenLoss, opEnsureMonths, withStaleEsts, isEmptyPatch, opRecompute, cnyByNotice,
  type OpsState, type OpPatch, type CellEdit,
} from '@shared/sched/ops'
import {
  DEFAULT_SHIFTS, DEFAULT_QUOTA_ITEMS, DEFAULT_RULES, clone,
  type MonthDoc, type PrebookDoc, type EstDoc, type LockInfo, type NoticeItem, type LogDoc, type CnyDoc, type HolidayDoc,
} from '@shared/sched/types'
import { stripSharedRota } from '@shared/sched/groups'
import { syncCnyCells } from '@shared/sched/cnySync'
import type { CnySwapCell } from '@shared/sched/cnyOrder'

/**
 * 排班者手機的流程操作（ADR-015）：以共用 ops 產生變更，寫進本機文件（dirty）後同步 SchDocs。
 * 開始排班、發布、退回、取鎖須連線；持鎖時改格可離線，恢復連線自動上傳。
 */
const DEVICE_KEY = 'mb_sched_device'

export function deviceId(): string {
  let id = localStorage.getItem(DEVICE_KEY)
  if (!id) { id = `phone-${crypto.randomUUID()}`; localStorage.setItem(DEVICE_KEY, id) }
  return id
}

export class LockedError extends Error {
  constructor(public holder: LockInfo) { super(`${holder.name} 正在排班`) }
}

export function snapshot(): OpsState {
  const byPrefix = <T>(prefix: string) => Object.fromEntries(
    Object.keys(sched.docs).filter(k => k.startsWith(prefix)).map(k => [k.slice(prefix.length), clone(sched.docs[k] as T)]),
  )
  return {
    people: clone(doc('people') ?? []), shifts: clone(doc('shifts') ?? DEFAULT_SHIFTS),
    quotaItems: clone(doc('quotaItems') ?? DEFAULT_QUOTA_ITEMS), rules: clone(doc('rules') ?? DEFAULT_RULES),
    holidays: clone(doc('holidays') ?? { days: {}, workdays: [], cny: [] }), holidayDuty: clone(doc('holidayDuty') ?? {}),
    duty84: clone(doc('duty84') ?? { log: [], removedDates: [], addedDates: [] }), cny: clone(doc('cny') ?? { lastD: {}, log: [] }),
    debts: clone(doc('debts') ?? []),
    months: byPrefix<MonthDoc>('month:'), prebooks: byPrefix<PrebookDoc>('prebook:'),
  }
}

export async function applyPatch(p0: OpPatch): Promise<void> {
  // 8-4／春節全院共用，只有 super 的操作才存回（ADR-025）
  const p = sched.me?.role === 'super' ? p0 : stripSharedRota(p0).patch
  for (const m of p.months) await writeLocalDoc(`month:${m.ym}`, m)
  for (const pb of p.prebooks) await writeLocalDoc(`prebook:${pb.ym}`, pb)
  if (p.duty84) await writeLocalDoc('duty84', p.duty84)
  if (p.cny) await writeLocalDoc('cny', p.cny)
  if (p.debts) await writeLocalDoc('debts', p.debts)
  if (p.notices.length) await writeLocalDoc('notices', [...(doc<NoticeItem[]>('notices') ?? []), ...p.notices])
  for (const e of p.ests) await writeLocalDoc(`est:${e.ym}`, e)
  const byScope = new Map<string, LogDoc>()
  for (const l of p.logs) {
    const d = byScope.get(l.scope) ?? clone(doc<LogDoc>(`log:${l.scope}`) ?? { key: l.scope, entries: [] })
    d.entries.push({ at: new Date().toISOString(), actor: l.actor, action: l.action, detail: l.detail })
    if (d.entries.length > 2000) d.entries.splice(0, d.entries.length - 2000)
    byScope.set(l.scope, d)
  }
  for (const [scope, d] of byScope) await writeLocalDoc(`log:${scope}`, d)
}

const actor = () => `${sched.me?.name ?? '排班者'}（手機）`
const now = () => new Date().toISOString()
const requireOnline = () => { if (sched.offline) throw new Error('目前離線，這個操作需要連線') }

// ── 排班鎖 ────────────────────────────────────────────────────────────
export const lockOf = (ym: string) => doc<LockInfo | null>(`lock:${ym}`) ?? null
export const hasLock = (ym: string) => lockOf(ym)?.machine === deviceId()

export async function acquireLock(ym: string, force = false): Promise<void> {
  requireOnline()
  await syncSchedDocs()
  const cur = lockOf(ym)
  const d = lockDecision(cur, deviceId(), Date.now(), force)
  if (!d.ok) throw new LockedError(cur!)
  await writeLocalDoc(`lock:${ym}`, { his: '', name: sched.me?.name ?? '', machine: deviceId(), at: now() } satisfies LockInfo)
  if (d.takeover) await applyPatch({ months: [], prebooks: [], notices: [], ests: [], warnings: [], logs: [{ scope: ym, action: '接手排班鎖', detail: `由 ${cur!.name} 手上${d.stale ? '（逾時）' : '強制'}接手`, actor: actor() }] })
  await syncSchedDocs()
  if (lockOf(ym)?.machine !== deviceId()) throw new LockedError(lockOf(ym)!)
}

export async function releaseLock(ym: string): Promise<void> {
  if (hasLock(ym)) await writeLocalDoc(`lock:${ym}`, null)
  await syncSchedDocs()
}

// ── 流程 ─────────────────────────────────────────────────────────────
export async function startMonth(ym: string, force = false): Promise<void> {
  requireOnline()
  await acquireLock(ym)
  await applyPatch(opStartMonth(snapshot(), ym, force, actor(), now()))
  await syncSchedDocs()
}

async function publishSheet(ym: string): Promise<boolean> {
  try { await gas('schPublish', { ym, group: sched.group }); return true } catch { return false }
}

export async function publishMonth(ym: string, unresolved: number): Promise<boolean> {
  requireOnline()
  if (!hasLock(ym)) throw new Error('排班鎖不在這支手機，請先取得排班鎖')
  await applyPatch(opPublish(snapshot(), ym, unresolved, actor(), now()))
  await releaseLock(ym)
  return publishSheet(ym)
}

export async function revertMonth(ym: string): Promise<void> {
  requireOnline()
  const p = opRevert(snapshot(), ym, actor(), now())
  await acquireLock(ym)
  await applyPatch(p)
  await syncSchedDocs()
}

export async function editCells(ym: string, layer: 'pre' | 'sched', edits: CellEdit[], reason?: { text: string; approved: boolean }): Promise<number> {
  const s = snapshot()
  const p = opEditCells(s, ym, layer, edits, { actor: actor(), actorPersonId: sched.me?.id ?? null, actorHis: sched.me?.id ?? '', now: now(), reason })
  await applyPatch(p)
  const n = p.months.length + p.prebooks.length
  if (s.months[ym]?.status === 'published' && n) await syncSchedDocs().then(() => publishSheet(ym))
  else void syncSchedDocs()
  return n
}

/** 換到春節 D／N 時輪值表一起換；非 super 不能寫輪值表，改通知 super */
const swapPatch = (p: OpPatch) => sched.me?.role === 'super' ? p : cnyByNotice(snapshot(), p, now())

export async function createSwap(ym: string, day: number, a: string, b: string, note: string): Promise<void> {
  await applyPatch(swapPatch(opCreateSwap(snapshot(), ym, day, a, b, note, actor(), now())))
  await syncSchedDocs()
  if (doc<MonthDoc>(`month:${ym}`)?.status === 'published') await publishSheet(ym)
}

export async function deleteSwap(ym: string, id: string): Promise<void> {
  await applyPatch(swapPatch(opDeleteSwap(snapshot(), ym, id, actor())))
  await syncSchedDocs()
  if (doc<MonthDoc>(`month:${ym}`)?.status === 'published') await publishSheet(ym)
}

/** 預填換人（開放預班）：與桌機共用 ops；需連線以免與他人同時改月份文件 */
export async function addPrefillSwap(ym: string, from: string, to: string, cells: { day: number; code: string }[], note: string): Promise<void> {
  requireOnline()
  await applyPatch(opAddPrefillSwap(snapshot(), ym, from, to, cells, note, actor(), now()))
  await syncSchedDocs()
}

export async function removePrefillSwap(ym: string, group: string): Promise<void> {
  requireOnline()
  await applyPatch(opRemovePrefillSwap(snapshot(), ym, group, actor(), now()))
  await syncSchedDocs()
}

export async function settleDebt(id: string, note: string): Promise<void> {
  await applyPatch(opSettleDebt(snapshot(), id, note, actor(), now()))
  await syncSchedDocs()
}

/** 排班中 → 開放預班（ADR-020）：捨棄排班層，預班重新開放並通知全體 */
export async function reopenMonth(ym: string): Promise<void> {
  requireOnline()
  const p = opReopen(snapshot(), ym, actor(), now())
  await acquireLock(ym)
  await applyPatch(p)
  await releaseLock(ym)
}

export const reopenLoss = (ym: string) => sharedReopenLoss(snapshot(), ym)

/** 自動維持開放範圍（ADR-020）：排班者同步成功後執行；有變動才寫入並再同步一次 */
let ensuring = false
export async function autoEnsureMonths(): Promise<void> {
  if (ensuring || !isStaff() || sched.offline || sched.error) return
  ensuring = true
  try {
    const s = snapshot(), t = now()
    const ests = Object.fromEntries(Object.keys(sched.docs).filter(k => k.startsWith('est:')).map(k => [k.slice(4), doc<EstDoc>(k)]))
    const p = withStaleEsts(s, opEnsureMonths(s, new Date(), actor(), t), ests, t)
    if (isEmptyPatch(p)) return
    await applyPatch(p)
    await syncSchedDocs()
  } finally {
    ensuring = false
  }
}

/**
 * 春節輪序（super，全院共用）：存回 cny 後，逐一切到每個群組重算預填（同桌機「月份與輪值」改輪序），最後切回原群組。
 * swap：換班或取消換班時換了人的格子，已發布的班表一起改並重新推送。
 * fromYm：受影響的第一個月（下一次春節所在月份）；早於各群組第一個開放月份時從開放月份算起
 */
export async function saveCny(next: CnyDoc | null, reason: string, fromYm: string | null, holidays?: HolidayDoc, extraNotices: NoticeItem[] = [],
  swap?: { cells: CnySwapCell[]; undo: boolean }): Promise<{ notices: number; messages: string[] }> {
  requireOnline()
  if (sched.me?.role !== 'super') throw new Error('只有 super 可以修改春節輪序')
  if (next) await writeLocalDoc('cny', next)
  if (holidays) await writeLocalDoc('holidays', holidays)
  await applyPatch({ months: [], prebooks: [], notices: extraNotices, ests: [], warnings: [], logs: [{ scope: 'global', action: '輪值設定', detail: reason, actor: actor() }] })
  await syncSchedDocs()
  const home = sched.group
  const groups = sched.groups.length ? sched.groups.map(g => g.id) : [home]
  let notices = 0
  const messages: string[] = []
  try {
    for (const g of [home, ...groups.filter(x => x !== home)]) {
      await setActiveGroup(g)
      if (swap) {
        const q = syncCnyCells(snapshot(), swap.cells, swap.undo, actor(), now())
        messages.push(...q.warnings)
        if (!isEmptyPatch(q)) {
          await applyPatch(q)
          await syncSchedDocs()
          for (const m of q.months) {
            messages.push(`已同步 ${m.ym} 班表`)
            if (!await publishSheet(m.ym)) messages.push(`${m.ym} 班表未推送到手機`)
          }
        }
      }
      const s = snapshot()
      const open = Object.keys(s.months).sort().find(ym => s.months[ym].status === 'open') ?? null
      const from = [fromYm, open].filter((x): x is string => !!x).sort().pop()
      if (!open || !from) continue
      const p = opRecompute(s, from, g === home ? reason : `${reason}（${home} 帶動）`, now())
      if (isEmptyPatch(p)) continue
      await applyPatch(p)
      await syncSchedDocs()
      notices += p.notices.length
    }
  } finally {
    await setActiveGroup(home)
  }
  return { notices, messages: [...new Set(messages)] }
}

