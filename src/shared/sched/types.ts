/**
 * 排班系統 v3 領域型別與預設值（ADR-014，設計書 schedular.md v3）。
 * 所有狀態以「文件」為單位存放：全域文件（人員、班別、配額項目…）與每月文件（month / prebook）。
 */

export type Role = "super" | "scheduler" | "employee";

/** 全外科 NP 名單（人員主檔）；順序給 8-4 用，春節可另設獨立輪序（CnyDoc.order） */
export interface Person {
  id: string;
  name: string;
  unit: string;        // 所屬單位，例 "9A"
  /** 排班群組 id（ADR-025）；""＝未分組；舊資料沒有此欄，見 groups.ts personGroup() */
  group?: string;
  /** 到職日 YYYY-MM-DD（特休依到職週年計算，ADR-027） */
  hireDate?: string;
  ext: string;
  his: string;         // HIS 帳號（登入、手機對應）
  role: Role;
  code84: string;      // 8-4 輪值表代號（A–X）
  order: number;       // 8-4 輪序順序（春節未設定獨立輪序 CnyDoc.order 時也用這個）
  exempt84: boolean;
  exemptCny: boolean;
  active: boolean;
}

export type DayType = "weekday" | "saturday" | "sunday" | "holiday";
export const DAY_TYPES: { key: DayType; label: string }[] = [
  { key: "weekday",  label: "平日" },
  { key: "saturday", label: "週六" },
  { key: "sunday",   label: "週日" },
  { key: "holiday",  label: "國定假日" },
];

export type ShiftCategory = "D" | "N" | "OFF" | "S1" | "H3" | "OTHER";

export interface ShiftDef {
  code: string;
  name: string;
  color: string;       // COLOR_PALETTE key（palette.ts）
  hotkey: string;      // 鍵盤快速鍵（單一字元，可空）
  hours: number;
  staffing: boolean;   // 佔當日上班人力
  takesOff: boolean;   // 佔當日休假名額
  reducesOff: boolean; // 使當日可休 −1（離開單位，例 8-4）
  isRest: boolean;     // 算休息日（中斷連續上班）
  category: ShiftCategory;
  /** 假勤（ADR-027）：扣哪一種假、扣幾小時；沒有此欄時依代號（見 leave.ts leaveOf） */
  leave?: { kind: LeaveKind; hours: number } | null;
  /** 排此班累積的補假時數；沒有此欄時 12 小時以上的上班班別累積（時數 − 8） */
  compAccrue?: number;
  /** 值班費預設值（個人可覆蓋）；可依日別分價 */
  dutyPay?: DutyPay;
}

/** 特休、補假、補換假 */
export type LeaveKind = "annual" | "comp" | "swap";

/** 值班費的日別：春節優先，其次國定假日；補班日算平日 */
export type PayDay = "weekday" | "saturday" | "sunday" | "holiday" | "cny";
export const PAY_DAYS: { key: PayDay; label: string }[] = [
  { key: "weekday",  label: "平日" },
  { key: "saturday", label: "週六" },
  { key: "sunday",   label: "週日" },
  { key: "holiday",  label: "國定" },
  { key: "cny",      label: "春節" },
];
/** 值班費：單一金額（各日別同價），或依日別分價（沒填的日別用平日價） */
export type DutyPay = number | Partial<Record<PayDay, number>>;

/** 空白格：平日＝S1、週六＝H3；週日／國定假日不允許空白 */
export const BLANK_BY_DAYTYPE: Record<DayType, string | null> = {
  weekday: "S1", saturday: "H3", sunday: null, holiday: null,
};

export const DEFAULT_SHIFTS: ShiftDef[] = [
  { code: "D",    name: "白八",   color: "blue",    hotkey: "d", hours: 12, staffing: true,  takesOff: false, reducesOff: false, isRest: false, category: "D" },
  { code: "NrsD", name: "NrsD",   color: "cyan",    hotkey: "",  hours: 12, staffing: true,  takesOff: false, reducesOff: false, isRest: false, category: "D" },
  { code: "N",    name: "夜班",   color: "violet",  hotkey: "n", hours: 12, staffing: true,  takesOff: false, reducesOff: false, isRest: false, category: "N" },
  { code: "S1",   name: "正常班", color: "emerald", hotkey: "s", hours: 8,  staffing: true,  takesOff: false, reducesOff: false, isRest: false, category: "S1" },
  { code: "H3",   name: "週六半天", color: "yellow", hotkey: "h", hours: 4,  staffing: true,  takesOff: false, reducesOff: false, isRest: false, category: "H3" },
  { code: "OFF",  name: "休假",   color: "gray",    hotkey: "o", hours: 0,  staffing: false, takesOff: true,  reducesOff: false, isRest: true,  category: "OFF" },
  { code: "公假", name: "公假",   color: "pink",    hotkey: "g", hours: 8,  staffing: false, takesOff: true,  reducesOff: false, isRest: false, category: "OFF" },
  { code: "8-4",  name: "8-4 輪值", color: "orange", hotkey: "8", hours: 8,  staffing: false, takesOff: false, reducesOff: true,  isRest: false, category: "OTHER" },
  ...LEAVE_SHIFTS(),
];

/** 假別班別（ADR-027）：佔休假名額、中斷連續上班，不算應休 */
export function LEAVE_SHIFTS(): ShiftDef[] {
  const base = { hotkey: "", hours: 8, staffing: false, takesOff: true, reducesOff: false, isRest: true, category: "OTHER" as const };
  return [
    { ...base, code: "特休", name: "特休", color: "rose", leave: { kind: "annual", hours: 8 } },
    { ...base, code: "補假", name: "補假", color: "amber", leave: { kind: "comp", hours: 8 } },
    { ...base, code: "補換假", name: "補換假", color: "lime", leave: { kind: "swap", hours: 8 } },
  ];
}

/** 預班限制註記（不是班別） */
export const CONSTRAINT_MARKS = ["勿休", "勿值"] as const;
export type ConstraintMark = typeof CONSTRAINT_MARKS[number];

// ── 每月人員旗標 ──────────────────────────────────────────────────────
export interface Flags {
  active: boolean;
  support: boolean;
  noStaff: boolean;   // 新人獨立排班：不併入任何計算（人力、可休、配額、輪序、全外科預填、檢核、換班）
  noD: boolean;
  noN: boolean;
  nightTransfer: boolean;
  fixedHolidayOff: boolean;
  offHolidayOnly: boolean;
}
export type FlagKey = keyof Flags;
export const FLAG_DEFS: { key: FlagKey; label: string; short: string }[] = [
  { key: "active",          label: "在職",              short: "職" },
  { key: "support",         label: "支援人員",          short: "支" },
  { key: "noStaff",         label: "新人（獨立排班）",  short: "新" },
  { key: "noD",             label: "不排 D",            short: "⊘D" },
  { key: "noN",             label: "不排 N",            short: "⊘N" },
  { key: "nightTransfer",   label: "夜班配額轉出",      short: "N→" },
  { key: "fixedHolidayOff", label: "OFF 固定＝假日數",  short: "固休" },
  { key: "offHolidayOnly",  label: "OFF 只能排在假日",  short: "假休" },
];
export const emptyFlags = (): Flags => ({
  active: true, support: false, noStaff: false, noD: false, noN: false,
  nightTransfer: false, fixedHolidayOff: false, offHolidayOnly: false,
});

// ── 配額項目（super 設定）─────────────────────────────────────────────
/** 總數來源：D／N＝每日需求加總；OFF＝每日可休加總（可限星期幾） */
export type QuotaTotalSource = "D" | "N" | "OFF";
export interface QuotaItem {
  id: string;
  name: string;
  enabled: boolean;
  total: QuotaTotalSource;
  dow: number[] | null;      // 只算這些星期幾（0=日…6=六）；null＝全部
  countShifts: string[];     // 實際統計哪些班別
  exclude: FlagKey[];        // 這些旗標的人不參與
}
export const DEFAULT_QUOTA_ITEMS: QuotaItem[] = [
  { id: "D",     name: "D",       enabled: true, total: "D",   dow: null, countShifts: ["D", "NrsD"],  exclude: ["noD"] },
  { id: "N",     name: "N",       enabled: true, total: "N",   dow: null, countShifts: ["N"],          exclude: ["noN"] },
  { id: "OFF",   name: "OFF",     enabled: true, total: "OFF", dow: null, countShifts: ["OFF", "公假", "特休", "補假", "補換假"], exclude: ["support"] },
  { id: "W6OFF", name: "週六 OFF", enabled: true, total: "OFF", dow: [6],  countShifts: ["OFF"],        exclude: ["support"] },
];

// ── 檢核規則參數（super 設定）─────────────────────────────────────────
export interface RuleParams {
  maxConsecutiveWork: number;   // 1 連續上班上限
  maxConsecutiveDuty: number;   // 2 連續值班上限
  nightNextOnlyNOrOff: boolean; // 11 N 隔天只能 N 或 OFF
  revertHours: number;          // 發布後可退回時數
  disabled: string[];           // 關閉的規則代碼
}
export const DEFAULT_RULES: RuleParams = {
  maxConsecutiveWork: 6,
  maxConsecutiveDuty: 5,
  nightNextOnlyNOrOff: true,
  revertHours: 48,
  disabled: [],
};

// ── 人力表 ────────────────────────────────────────────────────────────
export interface Need { D: number; N: number; S1: number }
export type StaffingTable = Record<DayType, Need>;
export const DEFAULT_STAFFING: StaffingTable = {
  weekday:  { D: 1, N: 1, S1: 4 },
  saturday: { D: 1, N: 1, S1: 4 },
  sunday:   { D: 1, N: 1, S1: 0 },
  holiday:  { D: 1, N: 1, S1: 0 },
};
export interface StaffingRange { from: number; to: number; table: StaffingTable } // 日（1-based，含）
export interface Staffing {
  base: StaffingTable;
  ranges: StaffingRange[];
  dayAdjust: Record<number, number>;  // 單日可休微調（日 → ±n）
  /** 單日人力（日 → 當天需要的 D／N／S1），優先於人力表與區段。舊文件沒有此欄 */
  dayNeed?: Record<number, Need>;
}

// ── 國定假日 ──────────────────────────────────────────────────────────
export interface HolidayDoc {
  days: Record<string, string>;      // "YYYY-MM-DD" → 名稱
  workdays: string[];                // 補班日（視為平日）
  cny: { from: string; to: string }[]; // 春節輪值區間
  /** 春節區間內醫院照常上班的日子（一般日）：不排春節輪值、不算國定假日。舊文件沒有此欄 */
  cnyNormal?: string[];
  /** 關病房：放假前幾天關病房、開始春節輪值。春節輪值整段比 cny 放假區間提前這幾天（天數不變）。舊文件沒有此欄＝0 */
  cnyCloseDays?: number;
}

/** 國定假日抽籤結果：年 → 日期 → D/N 人員 id */
export type HolidayDutyDoc = Record<string, Record<string, { D?: string | null; N?: string | null }>>;

// ── 8-4 與春節 ────────────────────────────────────────────────────────
export interface Duty84Entry {
  date: string;          // YYYY-MM-DD
  personId: string | null;
  kind: string;          // 一般週日／連假末日／手動
  manual: boolean;       // 手動指定人選（重算時保留）
  note: string;
}
export interface Duty84Doc {
  log: Duty84Entry[];
  removedDates: string[]; // 手動刪除的自動日期
  addedDates: string[];   // 手動新增的日期
  /** 春節連假也排 8-4（連假最後一天）；預設不排。舊文件沒有此欄 */
  includeCny?: boolean;
}
export interface CnyDoc {
  lastD: Record<string, string | null>; // 春節年度 → 最後一天 D 的人（下一年 D 接續用）
  /**
   * 春節年度 → 最後一天 N 的人。上一年度有指定時，N 自成一條輪序（從這個人的下一位接）；
   * 沒有時沿用舊規則（第一天 N＝去年最後一天的 D，之後 N＝前一天的 D）。舊文件沒有此欄
   */
  lastN?: Record<string, string | null>;
  /**
   * 春節獨立輪序（人員 id，由上到下）。有設定時只用這份名單、不在名單上的人不排春節；
   * 沒有時沿用人員主檔順序（Person.order，與 8-4 共用）。舊文件沒有此欄
   */
  order?: string[];
  /**
   * 新人加入：人員 id → 從哪一年春節開始值班（之前的年度跳過）；lead＝那一年第一天由他起輪 D，
   * 之後從他的下一位往下接。舊文件沒有此欄
   */
  join?: Record<string, CnyJoin>;
  /** 換班（super 設定）：某天某班改由別人上。互換＝同一 group 的兩筆。輪序本身不受影響。舊文件沒有此欄 */
  swaps?: CnySwap[];
  /** orig：換班前輪序排的人（有換班的那一格才有） */
  log: { date: string; D: string | null; N: string | null; orig?: { D?: string | null; N?: string | null } }[];
}
export interface CnyJoin { year: string; lead: boolean }
export interface CnySwap {
  id: string;
  group: string;          // 同一次操作（互換的兩筆同 group），取消時一起還原
  date: string;
  code: "D" | "N";
  from: string;           // 輪序原本排的人
  to: string;             // 改由誰上
  at: string;
  by: string;
  note?: string;
}

/** 操作紀錄：每月一份（log:YYYYMM），全域設定類存 log:global */
export interface LogEntry {
  at: string;           // ISO
  actor: string;        // "system" 或操作者姓名
  action: string;       // 例：重新計算、改格、開始排班
  detail: string;
}
export interface LogDoc { key: string; entries: LogEntry[] }

/**
 * 存檔點（snap:YYYYMM-NN，每月固定 SNAP_SLOTS 格，一格一份文件；null＝空格）：
 * 整月排班層與預班層的快照，可在開放預班或排班中還原。
 */
export const SNAP_SLOTS = 50;
export interface SnapshotDoc {
  ym: string;
  slot: number;
  name: string;
  at: string;
  by: string;
  auto?: "start" | "publish";             // 自動建立：開始排班、發布前
  status: MonthStatus;                    // 建立當下的月份狀態
  schedule: Record<string, string[]>;
  origin: Record<string, CellOrigin[]>;
  prebook: Record<string, PrebookCell>;
}
export const snapKey = (ym: string, slot: number) => `${ym}-${String(slot).padStart(2, "0")}`;

/** 員工畫面用的衍生文件（est:YYYYMM）：月份狀態、每日可休、預估配額 */
export interface EstDoc {
  ym: string;
  status: MonthStatus;
  offSlots: number[];
  quotas: Record<string, Record<string, number>>;
  items: { id: string; name: string }[];
  updatedAt: string;
  prefilled?: boolean;   // false＝遠期月份，只能登記休假類與限制註記
  /** 本月名單上在職的人（含沒有配額的整月新人）；手機據此判斷能不能預班。舊文件沒有此欄 */
  members?: string[];
}

/** 通知（預班被覆蓋、被代改、發布、發布後異動）；personId 為收件人，雲端 notices 文件 */
export interface NoticeItem {
  id: string;
  personId: string;
  at: string;
  text: string;
  read: boolean;
  sent: boolean;
}

// ── 開放範圍（ADR-020）──────────────────────────────────────────────
/** 自下個月起開放預班的月數；前 NEAR_MONTHS 個月為近期（系統預填），其餘為遠期（只登記休假） */
export const OPEN_MONTHS = 6;
export const NEAR_MONTHS = 3;

// ── 每月文件 ──────────────────────────────────────────────────────────
export type MonthStatus = "open" | "scheduling" | "published";
export interface RosterEntry {
  personId: string;
  flags: Flags;
  /** 新人獨立排班至本月第幾日（含）；未設＝整月。只在 flags.noStaff 時有意義 */
  newUntil?: number;
}

/** 這一天是否仍在新人獨立排班期間 */
export function isNewOn(r: RosterEntry | undefined, day: number): boolean {
  return !!r?.flags.noStaff && (!r.newUntil || day <= r.newUntil);
}
/** 整個月都是新人獨立排班 */
export function isNewAllMonth(r: RosterEntry | undefined): boolean {
  return !!r?.flags.noStaff && !r.newUntil;
}
/** 沿用名單到下個月：本月已指定併入日期的新人，下個月起併入正式人力 */
export function carryRoster(roster: RosterEntry[]): RosterEntry[] {
  return roster.map(r => {
    const out: RosterEntry = { personId: r.personId, flags: { ...r.flags } };
    if (r.flags.noStaff && r.newUntil) out.flags.noStaff = false;
    return out;
  });
}
export type CellOrigin = "" | "pre" | "sys";
export interface WeekendPointers { wkN: string | null; satD: string | null; sunD: string | null }

export interface MonthDoc {
  ym: string;                             // "202611"
  status: MonthStatus;
  roster: RosterEntry[];
  staffing: Staffing;
  schedule: Record<string, string[]>;     // personId → 每日班別（index 0 = 1 號；"" = 空白）
  origin: Record<string, CellOrigin[]>;
  /** 發布時自動補上的空格（平日 S1、週六 H3）；期限內退回時還原成空白。舊文件沒有此欄 */
  blankFilled?: { personId: string; day: number; v: string }[];
  markers: Record<string, { v: string | null; x: string | null }>; // 配額項目 → V／X
  frozenQuotas: Record<string, Record<string, number>> | null;     // 發布時定案
  frozenQuotaExcludesCny?: true;          // 發布時 D／N 是否依扣除春節的規則定案
  frozenW6ExcludesCny?: true;             // 發布時週六 OFF 配額是否扣除春節
  frozenOffExcludesCny?: true;            // 發布時一般 OFF 配額是否扣除春節
  weekend: { start: WeekendPointers; end: WeekendPointers | null };
  startedAt: string | null;
  publishedAt: string | null;
  imported: boolean;
  swaps?: SwapRec[];                      // 換班紀錄（同日兩人互換）
  vOverride?: Record<string, string>;     // 手動指定的餘數起點 V（配額項目 → personId），優先於上月交接
  prefillSwaps?: PrefillSwap[];           // 預填換人（開放預班時把系統預填的班交給別人）
  weekendFirst?: Partial<Record<keyof WeekendPointers, string>>; // 手動指定週末輪序本月第一位
  changeLog?: ChangeRec[];                // 發布後異動紀錄
  prefilled?: boolean;                    // false＝遠期月份（只開放登記休假、不預填）；未設定視為已預填
}

/** 換班：同一天兩人互換班別（跨日換班＝兩筆；跨月未抵銷者成為欠班） */
export interface SwapRec {
  id: string;
  day: number;
  a: string;        // personId
  b: string;
  aCode: string;    // 互換前 a 的班別
  bCode: string;
  at: string;
  by: string;
  note: string;
  req?: string;       // 員工換班申請 id（同一張申請一起刪除）
  settled?: boolean;  // 已結算欠班（發布後的換班立即結算，重新發布不再重算）
}

/**
 * 預填換人：系統預填（週末輪序、國定假日、8-4、春節）的某格改由別人上。
 * 輪序照原本計算（指標不受影響），只是預填給 to；開始排班時轉成換班紀錄（SwapRec），
 * 配額目標與欠班沿用換班機制。週末 N 的兩天以同一個 group 綁定。
 */
export interface PrefillSwap {
  id: string;
  group: string;
  day: number;
  code: string;
  from: string;
  to: string;
  at: string;
  by: string;
  note: string;
}

/** 發布後修改（必填原因） */
export interface ChangeRec {
  at: string;
  by: string;
  personId: string;
  day: number;
  from: string;
  to: string;
  reason: string;
  approved: boolean; // 核准偏離：此人配額不符不再警告
}

/** 欠班：from 欠 to（to 多上了 from 的班），依配額項目計 */
export interface DebtRec {
  id: string;
  from: string;
  to: string;
  item: string;
  qty: number;
  ym: string;
  settledAt: string | null;
  note: string;
}

/** 排班鎖（每月一份，lock:YYYYMM） */
export interface LockInfo {
  his: string;
  name: string;
  machine: string;
  at: string;
}

export interface PrebookCell {
  v: string | null;       // 班別或限制註記；null＝已刪除（墓碑）
  src: "emp" | "sys";
  by: string;             // HIS 帳號或 "system"
  at: string;             // ISO 時間
  reason?: string;
  auto?: boolean;         // 週日／國定假日／春節自動補的 OFF（排班者可改、員工只能改公假）
}
export interface PrebookDoc {
  ym: string;
  cells: Record<string, PrebookCell>;     // key = `${personId}|${day}`
}

export const cellKey = (personId: string, day: number) => `${personId}|${day}`;

export function newId(): string {
  return crypto.randomUUID();
}

export function emptyMonth(ym: string): MonthDoc {
  return {
    ym, status: "open", roster: [],
    staffing: { base: structuredClone(DEFAULT_STAFFING), ranges: [], dayAdjust: {} },
    schedule: {}, origin: {}, markers: {}, frozenQuotas: null,
    weekend: { start: { wkN: null, satD: null, sunD: null }, end: null },
    startedAt: null, publishedAt: null, imported: false, swaps: [], changeLog: [],
  };
}

/** 深拷貝（可用於 Vue reactive 物件；structuredClone 無法複製 Proxy） */
export function clone<T>(v: T): T {
  return JSON.parse(JSON.stringify(v));
}
