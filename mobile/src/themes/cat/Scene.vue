<script setup lang="ts">
import { ref, watch, onUnmounted } from 'vue'
import { sweep, sprites } from './assets/loading/loading.json'
import type { Level } from '../registry'

const props = defineProps<{
  mode: 'header' | 'login' | 'preview'
  busy?: boolean
  success?: boolean
  motion: Level
}>()
const state = ref<'idle' | 'chase' | 'enter'>('idle')
const pos = ref(.5), direction = ref(1), frame = ref(12), jump = ref(0)
const entry = ref(0)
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
  entry.value = 0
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
  const startHeight = jump.value
  const start = performance.now()
  const runMs = 100 + (1-origin) * 380
  state.value = 'enter'
  direction.value = 1
  function tick(now: number) {
    const elapsed = Math.max(0, now - start)
    if (elapsed < runMs) {
      pos.value = origin + (1-origin) * elapsed / runMs
      frame.value = Math.floor(elapsed / 60) % 8
      jump.value = startHeight * Math.max(0, 1 - elapsed / 120)
    } else {
      const t = (elapsed-runMs)/320
      if (t >= 1) return rest()
      // 後腳最後穿過洞口。固定裁切邊緣，讓身體逐步被樹幹遮住。
      pos.value = 1
      entry.value = t
      frame.value = t < .16 ? 9 : t < .65 ? 10 : 11
      jump.value = Math.round(6 * Math.sin(Math.PI * t))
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
    <div v-if="mode!=='login'" class="hollow" />
    <div v-if="mode==='login' || state!=='idle'" class="actor"
      :style="{ '--advance': entry * 54 + 'px', '--depth': 1 - entry * .45 }">
      <span class="shade" />
      <i v-if="mode==='login'" class="lounging" :class="{ breathing:motion==='full' }" />
      <i v-else class="runner" :style="{ backgroundPositionX:-48*frame+'px', bottom:jump+'px' }" />
      <i v-if="state==='chase'" class="butterfly" />
    </div>
    <div v-if="state==='chase'" class="beam" />
  </div>
</template>

<style scoped>
.valley { position:relative; overflow:hidden; isolation:isolate; image-rendering:pixelated; height:44px; --zoom:.84; --inset:32px; }
.login,.preview { height:auto; aspect-ratio:256/76; --zoom:1.55; --inset:52px; }
.hills,.trail { position:absolute; inset:0; background:var(--village) center / 100% 100% no-repeat; }
.trail { background-image:var(--trail); }
.header .hills,.header .trail {
  background-size:100% 70px; background-position:center bottom;
  mask-image:linear-gradient(transparent,#0009 42%,#000a 71%,transparent);
}
.hills { inset-inline:-3%; transition:transform .24s ease-out }
.trail { inset-inline:-7%; transition:transform .24s ease-out }
.chase .hills { transform:translateX(calc(2% - 4% * var(--ratio))); transition:none }
.chase .trail { transform:translateX(calc(5% - 10% * var(--ratio))); transition:none }
.actor { position:absolute; left:calc(var(--inset) + var(--track) * var(--ratio)); bottom:13%; transform:scaleX(var(--dir)) scale(var(--zoom)); }
.actor i,.shade { position:absolute; bottom:0; image-rendering:pixelated; }
.shade { left:-20px; width:40px; height:5px; background:#44243355; border-radius:50%; bottom:-3px }
.lounging { width:48px; height:40px; left:-24px; background:url('./assets/loading/sprawl.png'); filter:drop-shadow(0 1px 0 #ffe4ad88) }
.breathing { animation:relax 2.1s steps(8) infinite }
@keyframes relax { to { background-position-x:-384px } }
.runner { left:-24px; width:48px; height:40px; background:url('./assets/loading/cat.png'); filter:drop-shadow(0 1px 0 #ffe4ad88) }
.butterfly { width:14px; height:12px; left:20px; bottom:24px; background:url('./assets/loading/butterfly.png'); animation:flap .34s steps(4) infinite, drift .6s ease-in-out infinite alternate }
.hollow { position:absolute; right:0; bottom:5%; width:52px; height:44px; background:url('./assets/hollow.svg') no-repeat center/contain; transform-origin:right bottom; transform:scale(var(--zoom)) }
.preview .hollow { bottom:9% }
[data-tone="dark"] .hollow { filter:brightness(.78) hue-rotate(15deg) }
.valley:not(.login) { --track:calc(100% - var(--inset) - 55px * var(--zoom)) }
.valley.login { --track:calc(100% - 2 * var(--inset)) }
.enter .actor { clip-path:inset(-54px -29px -6px -32px) }
.enter .runner,.enter .shade { transform:translateX(var(--advance)) }
.enter .runner { transform-origin:center bottom; transform:translateX(var(--advance)) scale(var(--depth)) }
.beam { position:absolute; bottom:0; height:3px; width:42%; left:calc(var(--inset) + var(--track) * var(--ratio)); transform:translateX(-50%); background:linear-gradient(90deg,transparent,#fff2a4,transparent) }
@keyframes flap { to { background-position-x:-56px } }
@keyframes drift { to { transform:translate(-3px,-5px) } }
</style>
