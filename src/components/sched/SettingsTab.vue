<script setup lang="ts">
import { ref, onMounted } from "vue";
import { useSchedStore, saveGlobal, appendLog, actorName, recompute, leaveRulesOf, type GlobalKey } from "@/composables/useSchedStore";
import {
  leaveOf, compAccrueOf, LEAVE_LABELS, DEFAULT_LEAVE_RULES, hasDutyPay, fmtDutyPay, packDutyPay, unpackDutyPay, type LeaveRules,
} from "@/shared/sched/leave";
import { COLOR_PALETTE } from "@/shared/sched/palette";
import {
  DEFAULT_SHIFTS, DEFAULT_QUOTA_ITEMS, DEFAULT_RULES, FLAG_DEFS, LEAVE_SHIFTS, PAY_DAYS, newId, clone,
  type ShiftDef, type PayDay, type QuotaItem, type ShiftCategory, type FlagKey, type LeaveKind,
} from "@/shared/sched/types";
import { WEEKDAY_LABEL } from "@/shared/sched/calendar";
import { useUiSettings } from "@/stores/uiSettings";
import { desktopShiftColors } from "./shiftColors";
import SubTabs from "./SubTabs.vue";

const props = defineProps<{ canEdit: boolean }>();

// ── 子標籤：四個區塊分開顯示
type Section = "shifts" | "quota" | "leave" | "rules";
const SECTIONS: { key: Section; label: string }[] = [
  { key: "shifts", label: "班別" },
  { key: "quota",  label: "月配額項目" },
  { key: "leave",  label: "假勤參數" },
  { key: "rules",  label: "檢核規則" },
];
const section = ref<Section>("shifts");
const emit = defineEmits<{ toast: [msg: string] }>();
const store = useSchedStore();
const ui = useUiSettings();

const CATEGORIES: ShiftCategory[] = ["D", "N", "OFF", "S1", "H3", "OTHER"];
const SHIFT_BOOLS: { key: keyof ShiftDef; label: string; title: string }[] = [
  { key: "staffing",   label: "上班人力", title: "佔當日上班人力" },
  { key: "takesOff",   label: "休假名額", title: "佔當日休假名額" },
  { key: "reducesOff", label: "可休−1",   title: "離開單位：使當日可休人數 −1" },
  { key: "isRest",     label: "休息日",   title: "算休息日（中斷連續上班）" },
];

const timers: Partial<Record<GlobalKey, ReturnType<typeof setTimeout>>> = {};
function persist(key: GlobalKey) {
  if (!props.canEdit) return;
  clearTimeout(timers[key]);
  timers[key] = setTimeout(async () => {
    try {
      await saveGlobal(key);
      await appendLog("global", "班別與規則", `${KEY_LABEL[key] ?? key}已修改`, actorName());
      // 班別與配額項目影響配額與 V/X 交接，開放月份需重算
      if (key === "shifts" || key === "quotaItems") await recompute(null, `${KEY_LABEL[key]}修改`);
    } catch (e) {
      emit("toast", `儲存失敗：${(e as Error).message}`);
    }
  }, 500);
}
const KEY_LABEL: Partial<Record<GlobalKey, string>> = { shifts: "班別", quotaItems: "配額項目", rules: "檢核規則", leaveRules: "假勤參數" };

// ── 假勤（ADR-027）────────────────────────────────────────────
const LEAVE_KINDS: LeaveKind[] = ["annual", "comp", "swap"];
function setLeaveKind(s: ShiftDef, kind: string) {
  s.leave = kind ? { kind: kind as LeaveKind, hours: leaveOf(s)?.hours ?? leaveRules.value.hoursPerDay } : null;
  persist("shifts");
}
function setLeaveHours(s: ShiftDef, h: number) {
  const lv = leaveOf(s);
  if (lv) { s.leave = { ...lv, hours: h }; persist("shifts"); }
}
function setNum(s: ShiftDef, key: "compAccrue", v: string) {
  if (v === "") delete s[key]; else s[key] = Number(v);
  persist("shifts");
}
/** 展開中的值班費分價列 */
const payOpen = ref<ShiftDef | null>(null);
function setDutyPay(s: ShiftDef, day: PayDay, v: string) {
  const p = packDutyPay({ ...unpackDutyPay(s.dutyPay), [day]: v });
  if (p === undefined) delete s.dutyPay; else s.dutyPay = p;
  persist("shifts");
}

const leaveRules = ref<LeaveRules>(leaveRulesOf());
function saveLeaveRules() {
  store.leaveRules = clone(leaveRules.value);
  persist("leaveRules");
}
function resetLeaveRules() {
  leaveRules.value = clone(DEFAULT_LEAVE_RULES);
  saveLeaveRules();
}

// 這個群組還沒有特休／補假／補換假班別時自動補上，並計入 OFF 配額
onMounted(() => {
  if (!props.canEdit) return;
  const missing = LEAVE_SHIFTS().filter(l => !store.shifts.some(s => s.code === l.code));
  if (!missing.length) return;
  store.shifts.push(...missing);
  const off = store.quotaItems.find(q => q.id === "OFF");
  if (off) for (const m of missing) if (!off.countShifts.includes(m.code)) off.countShifts.push(m.code);
  persist("shifts");
  persist("quotaItems");
  emit("toast", `已加入假別班別：${missing.map(m => m.code).join("、")}`);
});

function colorStyle(key: string) {
  const c = desktopShiftColors(key, ui.resolvedDark);
  return { backgroundColor: c.bg, color: c.text };
}

// ── 班別 ─────────────────────────────────────────────────────
function addShift() {
  store.shifts.push({
    code: "新", name: "", color: "gray", hotkey: "", hours: 8,
    staffing: false, takesOff: false, reducesOff: false, isRest: false, category: "OTHER",
  });
  persist("shifts");
}
function removeShift(s: ShiftDef) {
  store.shifts.splice(store.shifts.indexOf(s), 1);
  persist("shifts");
}
function resetShifts() {
  store.shifts = structuredClone(DEFAULT_SHIFTS);
  persist("shifts");
}

// ── 配額項目 ─────────────────────────────────────────────────
function toggleIn<T>(arr: T[], v: T) {
  const i = arr.indexOf(v);
  if (i >= 0) arr.splice(i, 1); else arr.push(v);
}
function toggleDow(q: QuotaItem, d: number) {
  const list = q.dow ?? [];
  toggleIn(list, d);
  q.dow = list.length ? list.sort() : null;
  persist("quotaItems");
}
function toggleCount(q: QuotaItem, code: string) { toggleIn(q.countShifts, code); persist("quotaItems"); }
function toggleExclude(q: QuotaItem, f: FlagKey) { toggleIn(q.exclude, f); persist("quotaItems"); }
function addQuota() {
  store.quotaItems.push({ id: newId().slice(0, 8), name: "新項目", enabled: false, total: "OFF", dow: null, countShifts: ["OFF"], exclude: ["support"] });
  persist("quotaItems");
}
function removeQuota(q: QuotaItem) {
  if (DEFAULT_QUOTA_ITEMS.some(d => d.id === q.id)) { q.enabled = false; persist("quotaItems"); return; }
  store.quotaItems.splice(store.quotaItems.indexOf(q), 1);
  persist("quotaItems");
}

function resetRules() {
  store.rules = structuredClone(DEFAULT_RULES);
  persist("rules");
}
</script>

<template>
  <div class="h-full flex flex-col">
    <SubTabs v-model="section" :tabs="SECTIONS" />

    <div class="flex-1 min-h-0 overflow-y-auto p-5 space-y-8">
    <div v-if="!canEdit" class="text-xs text-warning">班別、配額項目、檢核規則只有 super 可以修改</div>

    <!-- 班別 -->
    <section v-if="section === 'shifts'" class="space-y-2">
      <div class="flex items-center gap-2">
        <h2 class="text-sm font-semibold text-fg">班別</h2>
        <span class="text-xs text-muted">空白格：平日＝S1、週六＝H3；週日與國定假日不允許空白</span>
        <template v-if="canEdit">
          <button class="ml-auto text-xs px-2 py-1 text-muted hover:text-fg" @click="resetShifts">還原預設</button>
          <button class="text-xs px-3 py-1 bg-accent hover:bg-accent-hover text-white rounded" @click="addShift">＋ 班別</button>
        </template>
      </div>
      <table class="text-xs">
        <thead class="text-muted text-left">
          <tr>
            <th class="px-2 py-1">代碼</th><th class="px-2">名稱</th><th class="px-2">顏色</th><th class="px-2">快速鍵</th>
            <th class="px-2">工時</th>
            <th v-for="b in SHIFT_BOOLS" :key="b.key" class="px-2 text-center" :title="b.title">{{ b.label }}</th>
            <th class="px-2">統計歸類</th>
            <th class="px-2" title="排這個班扣哪一種假、扣幾小時">扣假</th>
            <th class="px-2" title="排這個班累積的補假時數（空白＝12 小時以上的上班班別累積超出 8 小時的部分）">累積補假</th>
            <th class="px-2" title="值班費預設值，點開可依平日／週六／週日／國定／春節分價；個人可在手機設定自己的金額">值班費</th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          <template v-for="s in store.shifts" :key="s.code + store.shifts.indexOf(s)">
          <tr class="border-t border-hairline">
            <td class="px-2 py-1">
              <input v-model="s.code" :disabled="!canEdit" class="sched-input w-14 font-semibold" :style="colorStyle(s.color)" @change="persist('shifts')" />
            </td>
            <td class="px-2"><input v-model="s.name" :disabled="!canEdit" class="sched-input w-20" @change="persist('shifts')" /></td>
            <td class="px-2">
              <select v-model="s.color" :disabled="!canEdit" class="sched-input" @change="persist('shifts')">
                <option v-for="c in COLOR_PALETTE" :key="c.key" :value="c.key">{{ c.key }}</option>
              </select>
            </td>
            <td class="px-2"><input v-model="s.hotkey" maxlength="1" :disabled="!canEdit" class="sched-input w-8 text-center" @change="persist('shifts')" /></td>
            <td class="px-2"><input v-model.number="s.hours" type="number" min="0" step="0.5" :disabled="!canEdit" class="sched-input w-14" @change="persist('shifts')" /></td>
            <td v-for="b in SHIFT_BOOLS" :key="b.key" class="px-2 text-center">
              <input v-model="(s[b.key] as boolean)" type="checkbox" :disabled="!canEdit" @change="persist('shifts')" />
            </td>
            <td class="px-2">
              <select v-model="s.category" :disabled="!canEdit" class="sched-input" @change="persist('shifts')">
                <option v-for="c in CATEGORIES" :key="c" :value="c">{{ c }}</option>
              </select>
            </td>
            <td class="px-2 whitespace-nowrap">
              <select :value="leaveOf(s)?.kind ?? ''" :disabled="!canEdit" class="sched-input" @change="setLeaveKind(s, ($event.target as HTMLSelectElement).value)">
                <option value="">—</option>
                <option v-for="k in LEAVE_KINDS" :key="k" :value="k">{{ LEAVE_LABELS[k] }}</option>
              </select>
              <input v-if="leaveOf(s)" :value="leaveOf(s)!.hours" type="number" min="0" step="0.5" :disabled="!canEdit" class="sched-input w-12 ml-1"
                @change="setLeaveHours(s, Number(($event.target as HTMLInputElement).value))" /><span v-if="leaveOf(s)" class="text-muted ml-0.5">時</span>
            </td>
            <td class="px-2">
              <input :value="s.compAccrue ?? ''" :placeholder="String(compAccrueOf(s))" type="number" min="0" step="0.5" :disabled="!canEdit" class="sched-input w-14"
                @change="setNum(s, 'compAccrue', ($event.target as HTMLInputElement).value)" />
            </td>
            <td class="px-2">
              <button class="sched-input min-w-20 max-w-56 truncate text-left" :class="hasDutyPay(s.dutyPay) ? '' : 'text-muted'"
                :title="fmtDutyPay(s.dutyPay) || '未設定'" @click="payOpen = payOpen === s ? null : s">
                {{ fmtDutyPay(s.dutyPay) || "—" }}
              </button>
            </td>
            <td class="px-2">
              <button v-if="canEdit" class="text-muted hover:text-danger" @click="removeShift(s)">刪除</button>
            </td>
          </tr>
          <!-- 值班費依日別分價 -->
          <tr v-if="payOpen === s">
            <td colspan="14" class="px-2 pb-2">
              <div class="flex flex-wrap items-center gap-3 px-3 py-2 rounded border border-hairline bg-surface">
                <span class="font-semibold text-fg">{{ s.code }} 值班費</span>
                <label v-for="d in PAY_DAYS" :key="d.key" class="flex items-center gap-1 text-fg-secondary">{{ d.label }}
                  <input :value="unpackDutyPay(s.dutyPay)[d.key] ?? ''" type="number" min="0" step="50" :disabled="!canEdit" class="sched-input w-20"
                    :placeholder="d.key === 'weekday' ? '未設定' : '同平日'"
                    @change="setDutyPay(s, d.key, ($event.target as HTMLInputElement).value)" />
                </label>
                <span class="text-muted">空白＝同平日價；國定、春節空白時乘假勤參數的倍率</span>
              </div>
            </td>
          </tr>
          </template>
        </tbody>
      </table>
    </section>

    <!-- 配額項目 -->
    <section v-if="section === 'quota'" class="space-y-2">
      <div class="flex items-center gap-2">
        <h2 class="text-sm font-semibold text-fg">月配額項目</h2>
        <span class="text-xs text-muted">每項各有一組 V/X 餘數輪序；夜班配額轉出與 OFF 固定＝假日數固定套用在 N、OFF 項目</span>
        <button v-if="canEdit" class="ml-auto text-xs px-3 py-1 bg-accent hover:bg-accent-hover text-white rounded" @click="addQuota">＋ 項目</button>
      </div>
      <div class="space-y-2">
        <div v-for="q in store.quotaItems" :key="q.id" class="border border-hairline rounded p-3 space-y-2 bg-surface"
          :class="q.enabled ? '' : 'opacity-60'">
          <div class="flex items-center gap-3 text-xs">
            <label class="flex items-center gap-1"><input v-model="q.enabled" type="checkbox" :disabled="!canEdit" @change="persist('quotaItems')" />啟用</label>
            <input v-model="q.name" :disabled="!canEdit" class="sched-input w-24 font-semibold" @change="persist('quotaItems')" />
            <span class="text-muted">總數來源</span>
            <select v-model="q.total" :disabled="!canEdit" class="sched-input" @change="persist('quotaItems')">
              <option value="D">每日 D 需求加總</option>
              <option value="N">每日 N 需求加總</option>
              <option value="OFF">每日可休人數加總</option>
            </select>
            <button v-if="canEdit" class="ml-auto text-muted hover:text-danger" @click="removeQuota(q)">
              {{ DEFAULT_QUOTA_ITEMS.some(d => d.id === q.id) ? "停用" : "刪除" }}
            </button>
          </div>
          <div class="flex items-center gap-1 text-xs flex-wrap">
            <span class="text-muted w-20">限星期</span>
            <button v-for="(w, d) in WEEKDAY_LABEL" :key="d" :disabled="!canEdit"
              class="px-1.5 py-0.5 rounded border"
              :class="q.dow?.includes(d) ? 'bg-accent text-white border-accent' : 'border-hairline text-muted'"
              @click="toggleDow(q, d)">{{ w }}</button>
            <span class="text-muted ml-1">{{ q.dow ? "" : "（全部日子）" }}</span>
          </div>
          <div class="flex items-center gap-1 text-xs flex-wrap">
            <span class="text-muted w-20">統計班別</span>
            <button v-for="s in store.shifts" :key="s.code" :disabled="!canEdit"
              class="px-1.5 py-0.5 rounded border"
              :class="q.countShifts.includes(s.code) ? 'bg-accent text-white border-accent' : 'border-hairline text-muted'"
              @click="toggleCount(q, s.code)">{{ s.code }}</button>
          </div>
          <div class="flex items-center gap-1 text-xs flex-wrap">
            <span class="text-muted w-20">不參與</span>
            <button v-for="f in FLAG_DEFS.filter(f => f.key !== 'active')" :key="f.key" :disabled="!canEdit"
              class="px-1.5 py-0.5 rounded border"
              :class="q.exclude.includes(f.key) ? 'bg-accent text-white border-accent' : 'border-hairline text-muted'"
              @click="toggleExclude(q, f.key)">{{ f.label }}</button>
          </div>
        </div>
      </div>
    </section>

    <!-- 假勤參數（全院共用） -->
    <section v-if="section === 'leave'" class="space-y-2 text-xs">
      <div class="flex items-center gap-2">
        <h2 class="text-sm font-semibold text-fg">假勤參數</h2>
        <span class="text-muted">全院共用；特休依到職週年給額度，期滿未休轉展延保留一年</span>
        <button v-if="canEdit" class="ml-auto px-2 py-1 text-muted hover:text-fg" @click="resetLeaveRules">還原預設</button>
      </div>
      <div class="grid grid-cols-[14rem_auto] gap-y-2 items-center">
        <span class="text-fg-secondary">1 天＝幾小時</span>
        <input v-model.number="leaveRules.hoursPerDay" type="number" min="1" :disabled="!canEdit" class="sched-input w-16" @change="saveLeaveRules" />
        <span class="text-fg-secondary" title="班別沒有填國定／春節價時，平日價乘這個倍率">國定假日、春節值班費倍率</span>
        <input v-model.number="leaveRules.holidayPayRate" type="number" min="0" step="0.1" :disabled="!canEdit" class="sched-input w-16" @change="saveLeaveRules" />
        <span class="text-fg-secondary">排班時假別餘額低於（天）提醒</span>
        <input v-model.number="leaveRules.lowBalanceDays" type="number" min="0" step="0.5" :disabled="!canEdit" class="sched-input w-16" @change="saveLeaveRules" />
        <span class="text-fg-secondary" title="個人在手機填薪資結構時，時薪＝計入的月薪合計 ÷ 此數">時薪＝月薪 ÷</span>
        <input v-model.number="leaveRules.hourlyDivisor" type="number" min="1" :disabled="!canEdit" class="sched-input w-16" @change="saveLeaveRules" />
      </div>
      <div class="pt-1 text-fg-secondary">特休年資表</div>
      <div class="flex flex-wrap items-center gap-2">
        <span v-for="(st, i) in leaveRules.annual" :key="i" class="flex items-center gap-1 px-2 py-1 rounded border border-hairline bg-surface">
          滿<input v-model.number="st.months" type="number" min="1" :disabled="!canEdit" class="sched-input w-12" @change="saveLeaveRules" />個月
          <input v-model.number="st.days" type="number" min="0" :disabled="!canEdit" class="sched-input w-12" @change="saveLeaveRules" />天
          <button v-if="canEdit" class="text-muted hover:text-danger" @click="leaveRules.annual.splice(i, 1); saveLeaveRules()">×</button>
        </span>
        <button v-if="canEdit" class="px-2 py-1 text-muted hover:text-fg" @click="leaveRules.annual.push({ months: 12, days: 0 }); saveLeaveRules()">＋ 級距</button>
      </div>
      <div class="flex items-center gap-1">
        <span class="text-fg-secondary">超過最後一級後每滿一年加</span>
        <input v-model.number="leaveRules.incPerYear" type="number" min="0" :disabled="!canEdit" class="sched-input w-12" @change="saveLeaveRules" />
        <span class="text-fg-secondary">天，最多</span>
        <input v-model.number="leaveRules.maxDays" type="number" min="0" :disabled="!canEdit" class="sched-input w-12" @change="saveLeaveRules" />
        <span class="text-fg-secondary">天</span>
      </div>
    </section>

    <!-- 檢核規則 -->
    <section v-if="section === 'rules'" class="space-y-2 text-xs">
      <div class="flex items-center gap-2">
        <h2 class="text-sm font-semibold text-fg">檢核規則參數</h2>
        <span class="text-muted">違規只警告不阻擋；發布時列出未解決項目</span>
        <button v-if="canEdit" class="ml-auto px-2 py-1 text-muted hover:text-fg" @click="resetRules">還原預設</button>
      </div>
      <div class="grid grid-cols-[14rem_auto] gap-y-2 items-center">
        <span class="text-fg-secondary">連續上班天數上限（OFF 才中斷）</span>
        <input v-model.number="store.rules.maxConsecutiveWork" type="number" min="1" :disabled="!canEdit" class="sched-input w-16" @change="persist('rules')" />
        <span class="text-fg-secondary">連續值班（D/N）天數上限</span>
        <input v-model.number="store.rules.maxConsecutiveDuty" type="number" min="1" :disabled="!canEdit" class="sched-input w-16" @change="persist('rules')" />
        <span class="text-fg-secondary">N 隔天只能排 N 或 OFF</span>
        <input v-model="store.rules.nightNextOnlyNOrOff" type="checkbox" :disabled="!canEdit" class="justify-self-start" @change="persist('rules')" />
        <span class="text-fg-secondary">發布後可退回時數</span>
        <input v-model.number="store.rules.revertHours" type="number" min="0" :disabled="!canEdit" class="sched-input w-16" @change="persist('rules')" />
      </div>
    </section>
    </div>
  </div>
</template>
