<script setup lang="ts">
import { ref, watch, onUnmounted } from 'vue'
import { sweep, pushScene, sprites } from './assets/loading/loading.json'
import type { Level } from '../registry'

const props = defineProps<{
  mode: 'header' | 'login' | 'preview'
  busy?: boolean
  success?: boolean
  finish?: 'bed' | 'cup'
  motion: Level
}>()
const state = ref<'idle' | 'chase' | 'bed' | 'cup'>('idle')
const pos = ref(.5), direction = ref(1), frame = ref(12), jump = ref(0)
const cup = ref(''), splash = ref(-1), tucked = ref(false)
let raf = 0, timer = 0
function stop() {
  cancelAnimationFrame(raf)
  clearTimeout(timer)
}
function rest() {
  stop()
  state.value = 'idle'
  pos.value = .5
  direction.value = 1
  jump.value = 0
  frame.value = 12
  splash.value = -1
  tucked.value = false
}
function chase() {
  state.value = 'chase'
  const start = performance.now()
  function tick(now: number) {
    const ms = Math.max(0, now - start)
    const phase = ms / sweep.oneWayMs % 2
    direction.value = phase < 1 ? 1 : -1
    pos.value = phase < 1 ? phase : 2 - phase
    const t = phase % 1
    const segment = sweep.segments.reduce((last, s) => t >= s.from ? s : last)
    const clip = sprites.cat.clips[segment.clip as keyof typeof sprites.cat.clips]
    frame.value = clip[Math.floor(ms / 100) % clip.length]
    const { start: a, end: b, height } = sweep.jump
    jump.value = t > a && t < b ? Math.round(height * Math.sin(Math.PI * (t-a)/(b-a))) : 0
    raf = requestAnimationFrame(tick)
  }
  tick(start)
}
function finish() {
  const origin = pos.value
  const end = Math.min(.87, Math.max(.13, origin + .12 * direction.value))
  const start = performance.now()
  const ending = props.finish ?? (Math.random() < .5 ? 'bed' : 'cup')
  const times = sprites.push.frameMs
  const total = times.reduce((a,b) => a+b, 0)
  function tick(now: number) {
    const elapsed = Math.max(0, now - start)
    if (elapsed >= 800) { rest(); return }
    if (elapsed < 210) {
      jump.value = 0
      direction.value = end >= origin ? 1 : -1
      pos.value = origin + (end-origin) * elapsed / 210
      frame.value = Math.floor(elapsed/65) % 8
    } else {
      state.value = ending
      pos.value = end
      const t = (elapsed-210) / 590
      if (ending === 'bed') {
        tucked.value = t > .35
        frame.value = tucked.value ? 12 : 9
        jump.value = tucked.value ? 5 : Math.round(7 * Math.sin(t * Math.PI / .35))
      } else {
        // 杯子移到桌緣後加速落下，所有圖層都留在頁首景框內。
        let ms = t*total, i = 0
        while (i < times.length-1 && ms >= times[i]) ms -= times[i++]
        const coords = pushScene.cupCenterRotationDeg
        const [x,y,deg] = coords[i].map((v,k) => v+((coords[i+1]?.[k] ?? v)-v)*ms/times[i])
        frame.value = i
        cup.value = 'translate(' + (x-8) + 'px,' + (y-8) + 'px) rotate(' + deg + 'deg)'
        if (i >= pushScene.splash.startFrame) splash.value = Math.min(4, Math.floor(((i === 11 ? times[10] : 0)+ms)/115))
      }
    }
    raf = requestAnimationFrame(tick)
  }
  tick(start)
}
function sync() {
  stop()
  if (document.hidden || props.motion !== 'full') return rest()
  if (props.busy) {
    rest()
    timer = window.setTimeout(chase, props.mode === 'preview' ? 0 : 300)
  } else if (state.value === 'chase' && props.success) finish()
  else rest()
}
watch(() => [props.busy, props.motion], sync, { immediate: true, flush: 'post' })
document.addEventListener('visibilitychange', sync)
onUnmounted(() => { stop(); document.removeEventListener('visibilitychange', sync) })
</script>

<template>
  <div class="valley" :class="[mode, state]" aria-hidden="true" :style="{ '--ratio':pos, '--dir':direction }">
    <div class="hills" /><div class="trail" />
    <div class="actor">
      <span class="shade" />
      <div v-if="state === 'cup'" class="desk">
        <i class="pusher" :style="{ backgroundPositionX: -48*frame+'px' }" />
        <i class="glass-cup" :style="{ transform:cup }" />
        <i v-if="splash >= 0" class="water" :style="{ backgroundPositionX: -32*splash+'px' }" />
      </div>
      <template v-else>
        <i v-if="mode==='login'" class="lounging" :class="{ breathing:motion==='full' }" />
        <i v-else class="runner" :style="{ backgroundPositionX:-48*frame+'px', bottom:jump+'px' }" />
        <i v-if="state==='chase'" class="butterfly" />
        <i v-if="tucked" class="basket" />
        <i v-if="tucked || (state==='idle' && mode!=='login')" class="sleep-mark" />
      </template>
    </div>
    <div v-if="state==='chase'" class="beam" />
  </div>
</template>

<style scoped>
.valley { position:relative; overflow:hidden; isolation:isolate; image-rendering:pixelated; height:44px; --zoom:.84; --inset:32px; }
.login,.preview { height:auto; aspect-ratio:256/76; --zoom:1.55; --inset:52px; }
.hills,.trail { position:absolute; inset:0; background:var(--village) center / 100% 100% no-repeat; }
.trail { background-image:var(--trail); }
.header .hills,.header .trail { background-size:100% 70px; background-position:center bottom }
.hills { inset-inline:-3%; transition:transform .24s ease-out }
.trail { inset-inline:-7%; transition:transform .24s ease-out }
.chase .hills { transform:translateX(calc(2% - 4% * var(--ratio))); transition:none }
.chase .trail { transform:translateX(calc(5% - 10% * var(--ratio))); transition:none }
.actor { position:absolute; left:calc(var(--inset) + (100% - 2 * var(--inset)) * var(--ratio)); bottom:13%; transform:scaleX(var(--dir)) scale(var(--zoom)); }
.actor i,.shade,.desk { position:absolute; bottom:0; image-rendering:pixelated; }
.shade { left:-20px; width:40px; height:5px; background:#44243355; border-radius:50%; bottom:-3px }
.lounging { width:48px; height:40px; left:-24px; background:url('./assets/loading/sprawl.png'); filter:drop-shadow(0 1px 0 #ffe4ad88) }
.breathing { animation:relax 2.1s steps(8) infinite }
@keyframes relax { to { background-position-x:-384px } }
.runner,.pusher { left:-24px; width:48px; height:40px; background:url('./assets/loading/cat.png'); filter:drop-shadow(0 1px 0 #ffe4ad88) }
.butterfly { width:14px; height:12px; left:20px; bottom:24px; background:url('./assets/loading/butterfly.png'); animation:flap .34s steps(4) infinite, drift .6s ease-in-out infinite alternate }
.basket { left:-24px; width:48px; height:12px; background:url('./assets/loading/bed.png') }
.sleep-mark { left:3px; bottom:17px; width:18px; height:18px; background:url('./assets/loading/zzz.png') right center; filter:drop-shadow(1px 1px 0 #fff1c7) }
.desk { width:96px; height:80px; left:-22px; bottom:-5px; background:url('./assets/loading/table.png') left bottom no-repeat; transform-origin:left bottom; transform:scale(.55); }
.pusher { left:5px; top:0; background-image:url('./assets/loading/push.png') }
.glass-cup { left:0; top:0; width:16px; height:16px; background:url('./assets/loading/cup.png') }
.water { left:61px; top:56px; width:32px; height:24px; background:url('./assets/loading/splash.png') }
.beam { position:absolute; bottom:0; height:3px; width:42%; left:calc(var(--inset) + (100% - 2 * var(--inset)) * var(--ratio)); transform:translateX(-50%); background:linear-gradient(90deg,transparent,#fff2a4,transparent) }
@keyframes flap { to { background-position-x:-56px } }
@keyframes drift { to { transform:translate(-3px,-5px) } }
</style>
