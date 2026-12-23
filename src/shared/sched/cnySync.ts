/**
 * 春節輪值換人 → 已發布的班表（雙向同步；班表換班 → 輪值表在 cnyOrder.ts mirrorSwapsToCny）。
 * 純函式：對單一群組執行，跨群組時由呼叫端逐一切換群組，各群組只改自己名單上的人。
 */
import type { MonthDoc } from "./types";
import { newId, BLANK_BY_DAYTYPE } from "./types";
import { ymOfDate, dayOfDate, dayTypeOf } from "./calendar";
import type { CnySwapCell } from "./cnyOrder";
import { newIssues } from "./empSwap";
import { RULE_LABELS } from "./engine/validate";
import { emptyPatch, mergePatch, applyToState, opCreateSwap, opDeleteSwap, opEditCells, type OpsState, type OpPatch } from "./ops";

const REASON = "過年輪值換班";

/** 換班紀錄中與這格相同的對調（gave 把 code 交給 got），取最近一筆 */
function recOf(m: MonthDoc, day: number, code: string, gave: string, got: string) {
  return [...(m.swaps ?? [])].reverse().find(r => r.day === day
    && ((r.a === gave && r.b === got && r.aCode === code) || (r.b === gave && r.a === got && r.bCode === code)));
}

/**
 * cells：輪值表上換了人的格子（from＝原本的人、to＝改由誰上）；s.cny 必須是換好之後的輪值表。
 * undo：取消換班，優先刪除原本的換班紀錄（欠班一起還原），找不到才再對調一次。
 * - 兩人同群組：當天整格對調並記換班；班表已經換好的不重複套用
 * - 只有一人在這個群組：交出的人改休假（平日為白班），接手的人改成 D／N，記發布後異動
 */
export function syncCnyCells(s: OpsState, cells: CnySwapCell[], undo: boolean, actor: string, now: string): OpPatch {
  let p = emptyPatch(), st = s;
  const warnings: string[] = [];
  const req = newId();
  const nm = (id: string) => s.people.find(x => x.id === id)?.name ?? "—";
  for (const c of cells) {
    const ym = ymOfDate(c.date), day = dayOfDate(c.date);
    const m = st.months[ym];
    if (!m || m.status === "open") continue; // 開放預班由重算預填處理
    const inMonth = (id: string) => m.roster.some(r => r.personId === id && r.flags.active);
    const has = (id: string) => (m.schedule[id]?.[day - 1] ?? "") === c.code;
    const hasFrom = inMonth(c.from), hasTo = inMonth(c.to);
    if (!hasFrom && !hasTo) continue;
    if ((!hasTo || has(c.to)) && (!hasFrom || !has(c.from))) continue; // 班表已經換好
    const label = `${Number(ym.slice(4))}/${day} ${c.code} ${nm(c.from)} → ${nm(c.to)}`;
    if (m.status === "scheduling") { warnings.push(`${label}：這個月正在排班，班表請手動修改`); continue; }
    if ((hasFrom && !has(c.from)) || (hasTo && has(c.to))) { warnings.push(`${label}：班表和輪值表原本就不同，請手動修改`); continue; }

    let q: OpPatch;
    if (hasFrom && hasTo) {
      const rec = undo ? recOf(m, day, c.code, c.to, c.from) : undefined;
      if (rec) {
        const others = rec.req ? (m.swaps ?? []).filter(r => r.req === rec.req && r.day !== day).map(r => `${Number(ym.slice(4))}/${r.day}`) : [];
        if (others.length) warnings.push(`同一次換班的 ${others.join("、")} 也一起還原`);
        q = opDeleteSwap(st, ym, rec.id, actor);
      } else {
        q = opCreateSwap(st, ym, day, c.from, c.to, undo ? `取消${REASON}` : REASON, actor, now, req);
      }
      const chk = newIssues(st, applyToState(st, q), ym, c.from, c.to);
      const quiet = [RULE_LABELS.R12, RULE_LABELS.R9]; // 覆蓋預填、配額本來就會變
      warnings.push(...[...chk.hard, ...chk.soft].filter(x => !quiet.some(l => x.startsWith(l))));
    } else {
      const id = hasFrom ? c.from : c.to;
      const before = undo && hasFrom
        ? [...(m.changeLog ?? [])].reverse().find(x => x.personId === id && x.day === day && x.to === c.code && x.reason.startsWith(REASON))?.from : undefined;
      const value = hasTo ? c.code : before ?? (BLANK_BY_DAYTYPE[dayTypeOf(ym, day, st.holidays)] || "OFF");
      q = opEditCells(st, ym, "sched", [{ personId: id, day, value }], {
        actor, actorPersonId: null, actorHis: "", now, reason: { text: `${REASON}${undo ? "取消" : ""}（${nm(c.from)} → ${nm(c.to)}）`, approved: false },
      });
    }
    q = { ...q, notices: [] }; // 輪值換班本身已通知雙方
    p = mergePatch(p, q);
    st = applyToState(st, q);
  }
  return { ...p, warnings: [...new Set(warnings)] };
}
