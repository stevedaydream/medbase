<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from "vue";
import { useEventListener } from "@vueuse/core";
import { useRoute } from "vue-router";
import DutyDate from "@/shared/DutyDate.vue";
import { openUrl } from "@tauri-apps/plugin-opener";
import { getNpDutyUrl, loadNpDuty, localDateKey, NP_DUTY_UPDATED_EVENT, type NpDutyAssignment } from "@/composables/useNpDuty";
import { NP_WARDS, VS_UNITS, VS_PRIMARY, VS_OTHERS, dutyDate, addDays, withCarriedNight, isOnDuty, isTimedShift, shiftLabel, normName } from "@/shared/duty";
import { getDb } from "@/db";

type Ward = NpDutyAssignment["ward"];
interface DisplayRow extends NpDutyAssignment {
  /** 凌晨 00–08 仍在班上的「昨天夜八」 */
  carried: boolean;
}

const view = ref("today");
const card = ref<HTMLElement | null>(null);
const route = useRoute();
const group = ref<"NP" | "VS">("NP");
const rows = ref<DisplayRow[]>([]);
const loaded = ref(false);
const downloadUrl = ref("");
const now = ref(new Date());
const showOtherVs = ref(false);
/** 通訊錄（physicians）姓名 → HIS 帳號，姓名去空白後比對 */
const hisByName = ref<Record<string, string>>({});
let timer: ReturnType<typeof setInterval> | null = null;

const viewDate = computed(() => dutyDate(now.value, view.value));
const isToday = computed(() => localDateKey(viewDate.value) === localDateKey(now.value));
const failed = ref(false);
let request = 0;
const activeUnits = computed<readonly Ward[]>(() => group.value === "NP" ? NP_WARDS : VS_UNITS);
const activeRows = computed(() => rows.value.filter(row => activeUnits.value.includes(row.ward)));
/** VS 只常駐顯示總值，其餘科別收折 */
const otherVsUnits = VS_OTHERS;
const visibleUnits = computed<readonly Ward[]>(() => {
  if (group.value === "NP") return NP_WARDS;
  return showOtherVs.value ? [VS_PRIMARY, ...otherVsUnits] : [VS_PRIMARY];
});

// 在班判定與班別標籤見 shared/duty（手機首頁共用）
const isCurrent = (row: DisplayRow) => isOnDuty(row, now.value, isToday.value);
const isTimed = isTimedShift;

function wardRows(ward: Ward) {
  return rows.value.filter(row => row.ward === ward);
}

function rowKey(row: DisplayRow) {
  return `${row.id}-${row.carried ? "c" : ""}`;
}

function hisAccount(row: DisplayRow): string {
  return hisByName.value[normName(row.np_name)] ?? "";
}

async function loadHisAccounts() {
  const db = await getDb();
  const list = await db.select<{ name: string; his_account: string }[]>(
    "SELECT name, his_account FROM physicians WHERE his_account IS NOT NULL AND TRIM(his_account) != ''",
  );
  hisByName.value = Object.fromEntries(list.map(p => [normName(p.name), p.his_account.trim()]));
}

async function refresh() {
  now.value = new Date();
  const id = ++request;
  const date = localDateKey(viewDate.value);
  const today = isToday.value;
  try {
    const [current, yesterday] = await Promise.all([
      loadNpDuty(date),
      today && now.value.getHours() < 8 ? loadNpDuty(localDateKey(addDays(now.value, -1))) : [],
    ]);
    if (request !== id) return;
    rows.value = withCarriedNight(current, yesterday, now.value, today);
    failed.value = false;
    loaded.value = true;
    loadHisAccounts().catch(() => { hisByName.value = {}; });
    downloadUrl.value = await getNpDutyUrl().catch(() => "");
  } catch {
    if (request !== id) return;
    rows.value = [];
    failed.value = true;
    loaded.value = true;
  }
}

function switchView(v: string) {
  view.value = v;
  if (v !== "today" && v !== "tomorrow") group.value = "NP";
  loaded.value = false;
  refresh();
}

function resetDate() {
  if (view.value !== "today") switchView("today");
}

function onOutside(event: Event) {
  if (card.value && !event.composedPath().includes(card.value)) resetDate();
}

useEventListener(document, "pointerdown", onOutside, { capture: true });
useEventListener(document, "focusin", onOutside);
useEventListener(window, "blur", resetDate);
watch(() => route.path, resetDate);

function openDownload() {
  if (downloadUrl.value) openUrl(downloadUrl.value);
}

function onUpdated() { refresh(); }

onMounted(() => {
  refresh();
  window.addEventListener(NP_DUTY_UPDATED_EVENT, onUpdated);
  timer = setInterval(refresh, 60_000);
});

onUnmounted(() => {
  window.removeEventListener(NP_DUTY_UPDATED_EVENT, onUpdated);
  if (timer) clearInterval(timer);
});
</script>

<template>
  <section ref="card" class="flex flex-col h-[clamp(182px,26vh,260px)] border-t border-hairline py-2" aria-label="NP 與 VS 值班">
    <DutyDate class="shrink-0" :date="viewDate" @select="switchView" />
    <div class="grid shrink-0 grid-cols-4 gap-1 my-1 text-xs font-bold">
      <button v-for="v in ['today', 'tomorrow']" :key="v" @click="switchView(v)"
        class="rounded py-1.5 cursor-pointer hover:bg-raised"
        :class="view === v ? 'bg-accent/10 text-accent' : 'text-muted'">
        {{ v === 'today' ? '今日' : '明日' }}
      </button>
      <button v-for="g in (['NP', 'VS'] as const)" :key="g" @click="group = g"
        class="rounded py-1.5 cursor-pointer hover:bg-raised"
        :class="group === g ? 'bg-accent/10 text-accent' : 'text-muted'">{{ g }}</button>
    </div>
    <button v-if="failed && loaded" class="text-xs text-danger" @click="refresh">讀取失敗，重試</button>
    <div v-else-if="!loaded" class="text-xs text-muted">讀取中…</div>

    <!-- 這天完全沒有資料：多半是本月尚未匯入 -->
    <div v-else-if="!activeRows.length" class="min-h-0 overflow-y-auto space-y-1.5 text-xs">
      <p class="text-muted">尚無 {{ group }} 值班資料</p>
      <button v-if="downloadUrl" @click="openDownload"
        class="w-full rounded-lg border border-accent/30 bg-accent/10 px-2 py-1 font-bold text-accent hover:bg-accent/20 transition-colors cursor-pointer"
        :title="downloadUrl">
        ⬇ 下載班表
      </button>
      <p v-else class="text-xs text-muted leading-snug">可在「資料管理 → NP／VS 值班」設定班表下載網址</p>
    </div>

    <div v-else class="flex flex-col min-h-0 gap-1">
      <!-- 展開其他科別時限制高度並在卡片內捲動，收合按鈕留在外面，小視窗也按得到 -->
      <div :key="group + localDateKey(viewDate)" class="min-h-0 overflow-y-auto space-y-1.5 pr-1">
      <!-- VS 科別名稱較長，改為科別在上、醫師在下，讓姓名能用滿整行寬度 -->
      <div v-for="ward in visibleUnits" :key="ward" class="flex text-xs"
        :class="group === 'NP' ? 'items-start gap-2' : 'flex-col gap-0.5'">
        <span class="shrink-0 self-start rounded bg-accent/10 px-1 py-0.5 text-center font-bold text-accent"
          :class="group === 'NP' ? 'w-6' : 'text-2xs'">{{ ward }}</span>
        <div v-if="wardRows(ward).length" class="min-w-0 flex-1 space-y-0.5">
          <div
            v-for="person in wardRows(ward)"
            :key="rowKey(person)"
            class="flex w-full min-w-0 items-baseline gap-1 rounded px-1 -mx-1"
            :class="[
              isCurrent(person) ? 'bg-accent/15' : '',
              isToday && isTimed(person) && !isCurrent(person) ? 'opacity-75' : '',
            ]"
          >
            <span class="shrink-0 text-2xs font-bold" :class="isCurrent(person) ? 'text-accent' : 'text-muted'">{{ shiftLabel(person) }}</span>
            <span class="flex min-w-0 flex-wrap items-baseline gap-x-1">
              <span class="min-w-0 wrap-break-word font-semibold" :class="isCurrent(person) ? 'text-fg' : 'text-fg-secondary'">{{ person.np_name }}</span>
              <span v-if="hisAccount(person)" class="text-2xs tabular-nums text-muted">HIS {{ hisAccount(person) }}</span>
            </span>
            <span v-if="person.extension" class="ml-auto shrink-0 text-xs tabular-nums text-success">{{ person.extension }}</span>
          </div>
        </div>
        <span v-else class="py-0.5 text-xs text-muted">未排</span>
      </div>
      </div>
      <button v-if="group === 'VS'" @click="showOtherVs = !showOtherVs"
        class="shrink-0 w-full rounded px-1 py-0.5 text-xs font-bold text-muted hover:bg-accent/10 hover:text-accent transition-colors cursor-pointer">
        {{ showOtherVs ? '▴ 收合其他科別' : `▾ 其他科別（${otherVsUnits.length}）` }}
      </button>
    </div>
  </section>
</template>
