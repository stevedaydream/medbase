<script setup lang="ts">
import { ref, onMounted, onUnmounted } from 'vue'
import { cacheStatus, cached, catActive, chooseSkin, dark, decor, effects, fx, largeText, loadCat,
  loadError, pack, playful, reduceMotion, skin, type Level } from './registry'
const levels = [{ id:'full', label:'完整' }, { id:'lite', label:'精簡' }, { id:'off', label:'關閉' }] as const
const room = ref<HTMLDialogElement>()
const night = ref(false)
const previewFx = ref<Level>('full')
const playing = ref(false)
const cupPlaying = ref(false)
const loading = ref(false)
let timer = 0
onMounted(() => { if (!pack.value) void cacheStatus() })
function stop() {
  clearTimeout(timer)
  playing.value = false
  cupPlaying.value = false
}
async function preview() {
  loading.value = true
  const ok = await loadCat()
  loading.value = false
  if (!ok || !room.value) return
  night.value = dark.value
  previewFx.value = fx.value
  room.value.showModal()
}
function play() {
  clearTimeout(timer)
  playing.value = true
  timer = window.setTimeout(stop, 3250)
}
async function apply() {
  if (!reduceMotion.value) effects.value = previewFx.value
  await chooseSkin('cat')
  room.value?.close()
}
onUnmounted(stop)
</script>
<template>
  <div class="mt-4 space-y-3">
    <p class="font-bold text-fg">主題</p>
    <div class="grid grid-cols-2 gap-3">
      <button class="swatch" :aria-pressed="skin==='default'" @click="chooseSkin('default')">
        <span class="plain" aria-hidden="true"><i /><i /><i /></span>預設
      </button>
      <button class="swatch" :aria-pressed="skin==='cat'" :disabled="loading" @click="preview">
        <span class="cottage" aria-hidden="true" />喵咪
      </button>
    </div>
    <div class="flex items-center justify-between gap-2">
      <span class="text-xs text-muted" role="status">{{ loading ? '下載中…' : loadError || (cached ? '喵咪可離線使用' : pack ? '喵咪已載入' : '首次預覽需連線下載') }}</span>
      <button class="text-sm font-bold text-accent py-2 shrink-0" :disabled="loading" @click="preview">主題試衣間 ›</button>
    </div>
    <template v-if="catActive">
      <p v-if="fx === 'full' && decor === 'full'" class="text-xs text-muted">長按或輕撫小貓，牠會呼嚕。快速左右來回摸，牠會翻肚。在旁邊空白處拖曳，放手讓牠追毛線球。</p>
      <p v-else-if="decor !== 'off'" class="text-xs text-muted">點小貓，看看牠今天的心情。</p>
      <div v-for="item in ['裝飾','動畫']" :key="item" class="flex items-center gap-3">
        <span class="text-sm font-bold">{{ item }}</span>
        <div class="levels" role="group" :aria-label="item">
          <button v-for="v in levels" :key="v.id" :disabled="item==='動畫' && reduceMotion"
            :aria-pressed="(item==='動畫' ? fx : decor)===v.id" @click="item==='動畫' ? effects=v.id : decor=v.id">{{ v.label }}</button>
        </div>
      </div>
      <p v-if="reduceMotion" class="text-xs text-muted">依系統「減少動態效果」設定暫停動畫。</p>
      <label class="option"><input type="checkbox" v-model="playful"> 趣味更新文案</label>
    </template>
    <label class="option"><input type="checkbox" v-model="largeText"> 放大文字</label>
    <dialog ref="room" class="room" data-no-pull aria-label="喵咪主題試衣間" @close="stop">
      <article v-if="pack" class="cat-sample" :data-tone="night ? 'dark':'light'">
        <div class="flex items-center justify-between">
          <h2 class="font-bold text-lg">喵咪試衣間</h2>
          <button class="p-2" @click="night=!night">{{ night ? '切換淺色' : '切換深色' }}</button>
        </div>
        <component :is="pack.Scene" mode="preview" :motion="reduceMotion ? 'off' : previewFx"
          :busy="playing" success class="my-3 rounded-xl" />
        <div class="p-3 rounded-xl bg-elevated border border-hairline">
          <div class="flex items-center justify-between font-bold">
            <span>我的班表</span><small class="flex gap-1 items-center text-muted">
              <component v-if="playing && previewFx==='full' && !reduceMotion" :is="pack.Mouse" />
              {{ playing ? '更新中…' : '示範資料' }}</small>
          </div>
          <div class="grid grid-cols-7 text-center mt-3 gap-1">
            <div v-for="(d,i) in '一二三四五六日'" :key="d" class="rounded-lg py-2"
              :class="i===2?'paint bg-accent':'bg-sunken'">{{ d }}<br>{{ '白白休夜夜休休'[i] }}</div>
          </div>
        </div>
        <div class="levels my-4" role="group" aria-label="預覽動畫">
          <button v-for="v in levels" :key="v.id" :disabled="reduceMotion" :aria-pressed="(reduceMotion ? 'off':previewFx)===v.id"
            @click="stop(); previewFx=v.id">{{ v.label }}</button>
        </div>
        <div class="grid grid-cols-2 gap-2 font-bold" v-if="previewFx==='full' && !reduceMotion">
          <button class="bg-raised rounded-xl" :disabled="playing || cupPlaying" @click="play">試播跳進樹洞</button>
          <button class="bg-raised rounded-xl" :disabled="playing || cupPlaying" @click="cupPlaying=true">試播撥水杯</button>
        </div>
        <div v-if="cupPlaying && !reduceMotion" class="relative h-24 overflow-hidden mt-2 rounded-xl" aria-hidden="true">
          <component :is="pack.CupEvent" :start-x="10" preview @done="cupPlaying=false" />
          <div class="absolute inset-x-0 top-11 h-13 flex items-center justify-around bg-elevated">
            <span v-for="label in ['首頁','套組','通訊錄','班表','更多']" :key="label">{{ label }}</span>
          </div>
        </div>
        <p class="text-xs text-muted mt-3">預覽明暗只影響試衣間。套用後沿用外觀設定。</p>
        <div class="grid grid-cols-2 gap-2 font-bold mt-3">
          <button @click="room?.close()">取消</button>
          <button class="bg-accent paint rounded-xl" @click="apply">套用喵咪</button>
        </div>
      </article>
    </dialog>
  </div>
</template>
<style scoped>
.swatch { padding:5px; font-size:14px; font-weight:bold; border:2px solid var(--color-hairline); border-radius:14px }
.swatch[aria-pressed=true] { border-color:var(--color-accent);color:var(--color-accent) }
.swatch span { display:flex; height:52px; border-radius:8px; margin-bottom:5px; align-items:center; justify-content:center; gap:5px }
.cottage { background:url('./cat/assets/village-day.png') center/cover; image-rendering:pixelated }
.plain { background:#eef2f7 }
.plain i { width:18px; height:18px; border-radius:6px; background:#4338ca }
.plain i:nth-child(2) { background:#0e7490 }
.plain i:nth-child(3) { background:white }
.option { display:flex; align-items:center; gap:10px; min-height:40px; font-size:14px; font-weight:bold }
.option input { width:19px;height:19px;accent-color:var(--color-accent) }
.levels { flex:1; display:flex; background:var(--color-sunken); border-radius:12px; padding:4px }
.levels button { min-height:40px; flex:1; font-size:14px; font-weight:bold; color:var(--color-muted) }
.levels button[aria-pressed=true] { background:var(--color-elevated); border-radius:9px; color:var(--color-accent);box-shadow:var(--shadow-sm) }
.room { width:min(92vw,400px); margin:auto; border-radius:18px; max-height:90dvh }
.room::backdrop { background:#100f23a6 }
.cat-sample { padding:16px; background:var(--color-surface); color:var(--color-fg); font-size:14px }
.cat-sample button { min-height:44px }
</style>
