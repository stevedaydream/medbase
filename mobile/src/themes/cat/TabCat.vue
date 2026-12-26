<script setup lang="ts">
import { onMounted, onUnmounted, ref, watch } from 'vue'
import CupEvent from './CupEvent.vue'
import { approach, rollBall, stroke } from './play'
import { dailySlot, fx, decor } from '../registry'
import cat from './assets/loading/cat.png'
import groom from './assets/loading/groom.png'
import swat from './assets/loading/swat.png'
import belly from './assets/loading/belly.png'
import sprawl from './assets/loading/sprawl.png'
import puff from './assets/loading/puff.png'
import { sprites } from './assets/loading/loading.json'

const images = { cat, groom, swat, belly, puff, sprawl }
type Sheet = keyof typeof images
type Action = 'sit' | 'walk' | 'groom' | 'jump' | 'sigh' | 'swat' | 'belly' | 'pet' | 'puff' | 'sleep' | 'sprawl' | 'rub' | 'cup' | 'wake' | 'purr' | 'roll' | 'yarn'
const moods = [
  // 每四小時換一組偏好：撲向分頁的機率、短時間連點門檻、偏愛的閒置動作。
  { chase: .9, limit: 5, idle: 'walk' },
  { chase: .3, limit: 3, idle: 'sleep' },
  { chase: .6, limit: 4, idle: 'groom' },
  { chase: .7, limit: 6, idle: 'belly' },
  { chase: .4, limit: 3, idle: 'sit' },
  { chase: .8, limit: 4, idle: 'walk' },
] as const
const mood = () => moods[dailySlot(moods.length)]
const lane = ref<HTMLElement>()
const x = ref(0), face = ref(1), lift = ref(0)
const action = ref<Action>('sit')
const sheet = ref<Sheet>('groom'), frame = ref(0)
let timer = 0, raf = 0
let touches: number[] = []
let target: HTMLElement | undefined
const full = () => fx.value === 'full' && decor.value === 'full'
const ball = ref(0)
let velocity = 0
let pointer: number | undefined
let gesture: ReturnType<typeof stroke> | undefined
let hold = 0
const width = () => Math.max(0, (lane.value?.clientWidth ?? 48) - 48)
const center = (tab: HTMLElement) => {
  const r = tab.getBoundingClientRect()
  return Math.max(0, Math.min(width(), r.left + r.width / 2 - (lane.value?.getBoundingClientRect().left ?? 0) - 24))
}
function stop() {
  clearTimeout(timer)
  cancelAnimationFrame(raf)
  target = undefined
  lift.value = 0
}
function pose(name: Sheet, index: number) {
  sheet.value = name
  frame.value = index
}
function idle() {
  if (action.value === 'sleep') return play('wake')
  const choices: Action[] = ['sit', 'walk', 'groom', 'sleep', 'sprawl', 'cup', mood().idle, mood().idle]
  play(choices[Math.floor(Math.random() * choices.length)])
}
function play(next: Action, tab?: HTMLElement) {
  stop()
  action.value = next
  const later = (ms: number, fn = idle) => { timer = window.setTimeout(fn, ms) }
  if (!full()) {
    if (next === 'sprawl' || next === 'rub') pose('sprawl', next === 'rub' ? 5 : 0)
    else pose(next === 'belly' || next === 'pet' ? 'belly' : next === 'puff' ? 'puff' : 'groom',
      next === 'belly' || next === 'pet' ? 2 : 0)
    if (next !== 'sit') later(2200, () => play('sit'))
    return
  }
  if (next === 'cup') return
  if (next === 'yarn') {
    chase()
    return
  }
  if (next === 'purr') {
    pose('groom', 2)
    if (pointer === undefined) later(1400, () => play('sit'))
    return
  }
  if (next === 'wake' || next === 'roll') {
    const frames: [Sheet, number, number][] = next === 'wake'
      ? [['cat', 15, 150], ['cat', 9, 340], ['cat', 8, 180], ['groom', 1, 220]]
      : [['cat', 9, 90], ['belly', 0, 100], ['sprawl', 2, 140], ['belly', 2, 160]]
    let i = 0
    function advance() {
      const [name, index, ms] = frames[i++]
      pose(name, index)
      later(ms, i < frames.length ? advance : () => play(next === 'roll' ? 'pet' : 'sit'))
    }
    advance()
    return
  }
  if (next === 'sit' || next === 'sigh' || next === 'sleep') {
    if (next === 'sigh') {
      if (x.value < 16) face.value = 1
      if (x.value > width() - 16) face.value = -1
    }
    pose(next === 'sleep' ? 'cat' : 'groom', next === 'sleep' ? 12 : 0)
    later(next === 'sigh' ? 1600 : 3500 + Math.random() * 5000)
    return
  }
  if (next === 'walk' || next === 'jump') {
    target = tab
    const from = x.value
    const end = tab ? center(tab) : Math.random() * width()
    const duration = tab ? 400 + Math.min(300, Math.abs(end - from)) : Math.max(800, Math.abs(end - from) * 17)
    const start = performance.now()
    face.value = end >= from ? 1 : -1
    function move(now: number) {
      const t = Math.min(1, Math.max(0, (now - start) / duration))
      // 標籤展開時中心會跟著移動。
      const dest = target?.isConnected ? center(target) : end
      const flight = tab ? Math.max(0, Math.min(1, (t - .18) / .64)) : t
      x.value = Math.round(Math.min(width(), from + (dest - from) * flight))
      pose('cat', tab ? (t < .18 ? 9 : t < .82 ? 10 : 11) : Math.floor(Math.abs(x.value - from) / 6) % 8)
      lift.value = tab ? Math.round(5 * Math.sin(Math.PI * flight)) : 0
      if (t < 1) raf = requestAnimationFrame(move)
      else play('sit')
    }
    raf = requestAnimationFrame(move)
    return
  }
  const name = next === 'pet' ? 'belly' : next === 'rub' ? 'sprawl' : next
  const times = sprites[name].frameMs
  let step = next === 'pet' ? 2 : 0
  let loops = next === 'puff' ? 7 : name === 'belly' ? 4 : name === 'sprawl' ? 2 : 1
  function tick() {
    pose(name, step)
    const delay = times[step++]
    if (step === times.length) {
      if (--loops === 0) {
        later(delay, () => play(next === 'puff' ? 'groom' : 'sit'))
        return
      }
      step = name === 'belly' ? 2 : 0
    }
    later(delay, tick)
  }
  tick()
}
function visit(tab: HTMLElement) {
  if (pointer !== undefined || action.value === 'puff' || !full()) return
  if (Math.random() < mood().chase) play('jump', tab)
  else {
    face.value = center(tab) > x.value ? -1 : 1
    play('sigh')
  }
}
defineExpose({ visit })
function touch() {
  if (action.value === 'sleep') return play('wake')
  if (action.value === 'puff') return
  const now = performance.now()
  touches = touches.filter(t => now - t < 2000)
  touches.push(now)
  if (action.value === 'sprawl' || action.value === 'rub') {
    touches = []
    play('rub')
  } else if (action.value === 'belly' || action.value === 'pet') {
    touches = []
    play('pet')
  } else if (touches.length >= mood().limit) {
    touches = []
    const roll = Math.random()
    play(roll < .55 ? 'puff' : roll < .8 ? 'belly' : 'sigh')
  } else {
    const roll = Math.random()
    if (roll < .22) face.value *= -1
    play(roll < .22 ? 'sigh' : roll < .36 ? 'belly' : roll < .49 ? 'sprawl' : roll < .72 ? 'swat' : 'groom')
  }
}
function chase() {
  let previous = performance.now(), steps = 0, caught = 0, batted = false
  pose('cat', 9)
  function move(now: number) {
    const dt = Math.max(0, Math.min(.05, (now - previous) / 1000))
    previous = now
    const limit = width()
    if (pointer === undefined) {
      const rolled = rollBall(ball.value, velocity, dt, limit + 38)
      ball.value = rolled.x
      velocity = rolled.velocity
    }
    const gap = ball.value - x.value - 24
    if (Math.abs(gap) > 6) face.value = Math.sign(gap)
    if (Math.abs(gap) > 20) {
      const next = approach(x.value, ball.value, dt, limit)
      steps += Math.abs(next - x.value)
      x.value = next
      pose('cat', Math.floor(steps / 9) % 8)
      caught = 0
    } else {
      caught += dt
      pose('swat', caught < .15 ? 3 : caught < .32 ? 5 : 7)
      if (pointer === undefined && Math.abs(velocity) < 15) {
        if (!batted && caught >= .15) {
          // First contact bats the yarn away. Pin it on the second catch.
          batted = true
          velocity = face.value * 390
          caught = 0
        } else if (caught > .48) return play('sit')
      }
    }
    raf = requestAnimationFrame(move)
  }
  raf = requestAnimationFrame(move)
}

let lastMove = 0, response: 'purr' | 'roll' | undefined
function toss(e: MouseEvent) {
  if (e.detail || pointer !== undefined) return
  velocity = 0
  ball.value = x.value < width() / 2 ? width() + 32 : 16
  play('yarn')
}
function begin(e: PointerEvent) {
  if (!full() || !e.isPrimary || e.button !== 0 || pointer !== undefined || action.value === 'cup') return
  const el = lane.value!
  pointer = e.pointerId
  el.setPointerCapture(pointer)
  if ((e.target as Element).closest('.kitty')) {
    if (action.value !== 'puff') stop()
    response = undefined
    gesture = stroke(e.clientX, e.timeStamp)
    hold = window.setTimeout(() => {
      touches = []
      response = 'purr'
      play(response)
    }, 460)
  } else {
    touches = []
    velocity = 0
    lastMove = e.timeStamp
    ball.value = Math.max(10, Math.min(width() + 38, e.clientX - el.getBoundingClientRect().left))
    play('yarn')
  }
}
function drag(e: PointerEvent) {
  if (pointer !== e.pointerId) return
  if (gesture) {
    const result = gesture(e.clientX, e.timeStamp)
    if (!result || response === 'roll' || result === response) return
    response = result
    clearTimeout(hold)
    touches = []
    play(response)
  } else {
    const next = Math.max(10, Math.min(width() + 38, e.clientX - lane.value!.getBoundingClientRect().left))
    velocity = Math.max(-720, Math.min(720, (next - ball.value) * 1000 / Math.max(8, e.timeStamp - lastMove)))
    lastMove = e.timeStamp
    ball.value = next
  }
}
function release() {
  clearTimeout(hold)
  gesture = undefined
  pointer = undefined
}
function end(e: PointerEvent) {
  if (pointer !== e.pointerId) return
  const onCat = !!gesture
  release()
  if (e.type !== 'pointerup') return play('sit')
  if (!onCat) {
    if (e.timeStamp - lastMove > 90) velocity = 0
  } else if (response === 'purr') play('purr')
  else if (!response) touch()
}
function reset() {
  release()
  touches = []
  if (document.hidden) {
    stop()
    action.value = 'sit'
  }
  else play('sit')
}
function finishCup(left: number) {
  face.value = left > x.value ? 1 : -1
  x.value = left
  play('sit')
}
function resize() {
  x.value = Math.min(x.value, width())
  if (pointer !== undefined || action.value === 'cup' || action.value === 'yarn') reset()
}
watch([fx, decor], reset)
onMounted(() => {
  x.value = Math.round(width() / 2)
  reset()
  document.addEventListener('visibilitychange', reset)
  window.addEventListener('resize', resize)
})
onUnmounted(() => {
  release()
  stop()
  document.removeEventListener('visibilitychange', reset)
  window.removeEventListener('resize', resize)
})
</script>

<template>
  <CupEvent v-if="action === 'cup'" :start-x="x" @done="finishCup" />
  <div ref="lane" class="lane" data-no-pull :class="{ interactive: full() }"
    @pointerdown="begin" @pointermove="drag" @pointerup="end" @pointercancel="end" @lostpointercapture="end">
    <button v-if="full() && action !== 'cup'" type="button" class="toy" aria-label="丟毛線球"
      @click="toss" />
    <button v-show="action !== 'cup'" type="button" :aria-label="['belly','pet','sprawl','rub'].includes(action) ? '摸摸貓肚子' : '摸摸小貓'"
      :data-action="action" class="kitty" :style="{ transform: 'translateX(' + Math.round(x) + 'px)', '--side': face }"
      @click="(!full() || !$event.detail) && touch()">
      <span class="sprite" :style="{ backgroundImage: 'url(' + images[sheet] + ')', backgroundPositionX: -48 * frame + 'px',
        transform: 'translateY(' + -lift + 'px) scaleX(' + face + ')' }" />
      <span v-if="action === 'sigh'" class="breath" :class="{ leftward: face < 0 }" aria-hidden="true" />
      <span v-if="action === 'pet' || action === 'rub' || action === 'purr'" class="heart" aria-hidden="true" />
      <span v-if="action === 'purr'" class="purr" :class="{ reverse: x > width() / 2 }" aria-hidden="true">呼嚕</span>
      <span v-if="action === 'sleep'" class="zzz" aria-hidden="true" />
    </button>
    <span v-if="action === 'yarn'" class="yarn" aria-hidden="true"
      :style="{ transform: 'translateX(' + Math.round(ball) + 'px) rotate(' + Math.round(ball / 14) * 90 + 'deg)' }" />
  </div>
</template>

<style scoped>
.lane { position: absolute; inset: 0 0 auto; height: var(--companion-h); overflow: hidden; }
.kitty { position: absolute; left: 0; bottom: 0; width: 48px; height: 44px; touch-action: manipulation; }
.interactive, .interactive button { touch-action: pan-y pinch-zoom; user-select: none; -webkit-touch-callout: none; }
.toy { position: absolute; inset: 0; cursor: grab; }
.toy:focus-visible { outline-offset: -3px; }
.yarn {
  position: absolute; left: -10px; bottom: 1px; width: 20px; height: 20px; pointer-events: none;
  background: url('./assets/yarn.svg') center / contain; image-rendering: pixelated;
}
.purr {
  position: absolute; left: 100%; top: 6px; width: 36px; color: #663a35; background: #fff0ca;
  box-shadow: 0 2px #ae7659, 0 -2px #ae7659, 2px 0 #ae7659, -2px 0 #ae7659;
  font: bold 12px/18px sans-serif; animation: bob .6s steps(3) infinite alternate;
}
.reverse { left: -36px; }
[data-action="purr"] .sprite { animation: bob .35s steps(2) infinite alternate; }
[data-action="purr"] .heart { left: calc(17px - var(--side) * 15px); }
[data-action="roll"] .sprite { animation: tumble .49s steps(3); transform-origin: 50% 65%; }
@keyframes tumble {
  20% { rotate: calc(var(--side) * -9deg); }
  48% { translate: 0 -4px; rotate: calc(var(--side) * 16deg); }
  76% { rotate: calc(var(--side) * -7deg); }
}
@keyframes bob { to { translate: 0 -2px; } }
.sprite { position: absolute; inset: auto 0 0; height: 40px; image-rendering: pixelated; background-repeat: no-repeat; }
.heart, .breath, .zzz { position: absolute; pointer-events: none; }
.heart {
  width: 14px; height: 12px; left: 17px; top: 9px; background: #ee5271;
  clip-path: polygon(0 17%,14% 17%,14% 0,43% 0,43% 17%,57% 17%,57% 0,86% 0,86% 17%,100% 17%,100% 50%,50% 100%,0 50%);
  animation: float 1s steps(6) infinite;
}
.breath {
  top: 21px; left: 40px; width: 8px; height: 6px; background: #d4e2ec;
  box-shadow: 0 0 0 1px #8194a6, 3px -3px #a6bac9, 6px 1px #a6bac9;
  animation: sigh 1.4s steps(8) forwards;
}
.leftward { left: 0; --drift: -10px; }
.zzz { left: 16px; top: 0; width: 18px; height: 18px; background: url('./assets/loading/zzz.png') right center; }
@keyframes float { to { transform: translateY(-8px); opacity: .25; } }
@keyframes sigh { to { transform: translate(var(--drift, 10px), -7px); opacity: 0; } }
@media (prefers-reduced-motion: reduce) { .heart, .breath { animation: none; } }
</style>
