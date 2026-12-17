<script setup lang="ts">
import { onMounted, onUnmounted, ref, watch } from 'vue'
import CupEvent from './CupEvent.vue'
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
type Action = 'sit' | 'walk' | 'groom' | 'jump' | 'sigh' | 'swat' | 'belly' | 'pet' | 'puff' | 'sleep' | 'sprawl' | 'rub' | 'cup'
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
  const choices: Action[] = ['sit', 'walk', 'groom', 'sleep', 'sprawl', 'cup', mood().idle, mood().idle]
  play(choices[Math.floor(Math.random() * choices.length)])
}
function play(next: Action, tab?: HTMLElement) {
  stop()
  action.value = next
  const later = (ms: number, fn = idle) => { timer = window.setTimeout(fn, ms) }
  if (fx.value !== 'full' || decor.value !== 'full') {
    if (next === 'sprawl' || next === 'rub') pose('sprawl', next === 'rub' ? 5 : 0)
    else pose(next === 'belly' || next === 'pet' ? 'belly' : next === 'puff' ? 'puff' : 'groom',
      next === 'belly' || next === 'pet' ? 2 : 0)
    if (next !== 'sit') later(2200, () => play('sit'))
    return
  }
  if (next === 'cup') return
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
    const duration = tab ? 580 : Math.max(800, Math.abs(end - from) * 17)
    const start = performance.now()
    face.value = end >= from ? 1 : -1
    function move(now: number) {
      const t = Math.min(1, Math.max(0, (now - start) / duration))
      // 標籤展開時中心會跟著移動。
      const dest = target?.isConnected ? center(target) : end
      x.value = Math.round(Math.min(width(), from + (dest - from) * t))
      pose('cat', tab ? (t < .16 ? 9 : t < .68 ? 10 : 11) : Math.floor(t * duration / 100) % 8)
      lift.value = tab ? Math.round(5 * Math.sin(Math.PI * t)) : 0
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
  if (action.value === 'puff' || fx.value !== 'full' || decor.value !== 'full') return
  if (Math.random() < mood().chase) play('jump', tab)
  else {
    face.value = center(tab) > x.value ? -1 : 1
    play('sigh')
  }
}
defineExpose({ visit })
function touch() {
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
function reset() {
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
  if (action.value === 'cup') reset()
}
watch([fx, decor], reset)
onMounted(() => {
  x.value = Math.round(width() / 2)
  reset()
  document.addEventListener('visibilitychange', reset)
  window.addEventListener('resize', resize)
})
onUnmounted(() => {
  stop()
  document.removeEventListener('visibilitychange', reset)
  window.removeEventListener('resize', resize)
})
</script>

<template>
  <CupEvent v-if="action === 'cup'" :start-x="x" @done="finishCup" />
  <div ref="lane" class="lane" data-no-pull>
    <button v-show="action !== 'cup'" type="button" :aria-label="['belly','pet','sprawl','rub'].includes(action) ? '摸摸貓肚子' : '摸摸小貓'"
      :data-action="action" class="kitty" :style="{ transform: 'translateX(' + x + 'px)' }" @click="touch">
      <span class="sprite" :style="{ backgroundImage: 'url(' + images[sheet] + ')', backgroundPositionX: -48 * frame + 'px',
        transform: 'translateY(' + -lift + 'px) scaleX(' + face + ')' }" />
      <span v-if="action === 'sigh'" class="breath" :class="{ leftward: face < 0 }" aria-hidden="true" />
      <span v-if="action === 'pet' || action === 'rub'" class="heart" aria-hidden="true" />
      <span v-if="action === 'sleep'" class="zzz" aria-hidden="true" />
    </button>
  </div>
</template>

<style scoped>
.lane { position: absolute; inset: 0 0 auto; height: var(--companion-h); overflow: hidden; }
.kitty { position: absolute; left: 0; bottom: 0; width: 48px; height: 44px; touch-action: manipulation; }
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
