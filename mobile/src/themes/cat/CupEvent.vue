<script setup lang="ts">
import { ref, onMounted, onUnmounted } from 'vue'
import { sprites } from './assets/loading/loading.json'

// 座標以活動區底端為地面。杯子的圖層不受活動區裁切，也不攔截分頁。
const props = defineProps<{ startX: number; preview?: boolean }>()
const emit = defineEmits<{ done: [left: number] }>()
const stage = ref<HTMLElement>()
const glass = ref<HTMLCanvasElement>()
const x = ref(props.startX), facing = ref(1), frame = ref(0), pushing = ref(false)
const cupX = ref(0), cupY = ref(0), distance = ref(0)
let raf = 0

// 用圓台上下兩圈的投影畫杯身和杯口，繞 X 軸往鏡頭傾倒。
function draw(ctx: CanvasRenderingContext2D, t: number) {
  ctx.clearRect(0, 0, 80, 80)
  const tilt = .14 - 1.28*t
  const scale = 1 / (1 - .76*(1 - (1-t)**1.55))
  function ring(y: number, radius: number) {
    const points: [number,number][] = []
    for (let i = 0; i < 16; i++) {
      const a = i*Math.PI/8
      const z = radius*Math.sin(a)
      const depth = y*Math.sin(tilt) + z*Math.cos(tilt)
      const zoom = scale / (1 - depth*scale/170)
      points.push([Math.round(40 + radius*Math.cos(a)*zoom),
        Math.round(40 + (y*Math.cos(tilt)-z*Math.sin(tilt))*zoom)])
    }
    return points
  }
  function fill(points: [number,number][], color: string, outline = false) {
    ctx.beginPath()
    for (const [px,py] of points) ctx.lineTo(px,py)
    ctx.closePath()
    ctx.fillStyle = color
    ctx.fill()
    if (outline) {
      ctx.lineWidth = Math.max(1,scale*.7)
      ctx.strokeStyle = '#34354b'
      ctx.stroke()
    }
  }
  const top = ring(-7,6), water = ring(-3,5.5), bottom = ring(7,4)
  const hull = [...top.slice(8),top[0],...bottom.slice(0,9)]
  fill(hull,'#c6eeff')
  fill([...water.slice(8),water[0],...bottom.slice(0,9)],'#63b7df')
  fill(water,'#9ee6f6')
  fill([top[5],top[6],bottom[6],bottom[5]],'#f6ffff')
  fill([top[1],top[2],bottom[2],bottom[1]],'#386aab66')
  fill(hull,'transparent',true)
  fill(top,tilt < 0 ? '#b7f2ff' : '#eefaff',true)
  if (tilt < -.25) fill(ring(-7,4.5),'#4e98c3')
}

onMounted(() => {
  const context = glass.value!.getContext('2d')
  if (!context) return emit('done', x.value)
  const ctx = context
  const rect = stage.value!.getBoundingClientRect()
  const w = rect.width
  const floor = props.preview ? 125 : rect.bottom
  const beyond = props.preview ? 130 : window.innerHeight - rect.bottom + 60
  const dir = x.value + 24 < w/2 ? 1 : -1
  const start = Math.max(0, Math.min(w-48, x.value))
  const landing = dir > 0 ? w*.72 : w*.28
  const end = landing - 24 - dir*24
  const walkMs = Math.max(600, Math.abs(end-start)*10)
  const timings = sprites.push.frameMs
  const contact = timings.slice(0,8).reduce((a,b) => a+b,0)
  const began = performance.now()
  facing.value = dir
  cupX.value = landing
  draw(ctx,0)
  function animate(now: number) {
    const ms = Math.max(0,now-began)
    const walk = Math.max(0,ms-790)
    const push = walk-walkMs
    x.value = Math.round(start + (end-start)*Math.min(1,walk/walkMs))
    pushing.value = walk === 0 || push >= 0
    frame.value = walk === 0 ? 0 : Math.floor(walk/95)%8
    if (push >= 0) {
      let index = 0, spent = push
      while (index < timings.length-1 && spent >= timings[index]) spent -= timings[index++]
      frame.value = index
    }
    // 自由落下、短暫回彈、被撥出後先朝觀者翻轉，再墜出畫面。
    const drop = Math.min(1,ms/560)
    const bounce = Math.max(0,Math.min(1,(ms-560)/220))
    cupY.value = -8 - (floor+26)*(1-drop*drop) - 8*Math.sin(Math.PI*bounce)
    const t = Math.max(0,(push-contact)/650)
    if (t >= 1) return emit('done', x.value)
    if (t > 0) {
      distance.value = t
      cupY.value += beyond*t*t - 6*Math.sin(Math.PI*t)
      draw(ctx,t)
    }
    raf = requestAnimationFrame(animate)
  }
  animate(began)
})
onUnmounted(() => cancelAnimationFrame(raf))
</script>

<template>
  <div ref="stage" aria-hidden="true" class="cup-stage">
    <i class="paws" :class="{ pushing }" :style="{ transform:'translateX('+x+'px) scaleX('+facing+')', backgroundPositionX:-48*frame+'px' }" />
    <i class="contact" :style="{ left:cupX+'px', opacity:Math.max(0,1+Math.min(0,cupY+8)/80-distance*4) }" />
    <canvas ref="glass" width="80" height="80" :style="{ transform:'translate('+cupX+'px,'+cupY+'px)' }" />
  </div>
</template>

<style scoped>
.cup-stage { pointer-events:none; position:absolute; inset:0 0 auto; height:44px; z-index:4; image-rendering:pixelated }
.paws { position:absolute; width:48px; height:40px; bottom:1px; left:0; background:url('./assets/loading/cat.png'); filter:drop-shadow(0 1px 1px #48254966) }
.pushing { background-image:url('./assets/loading/push.png') }
.contact { position:absolute; bottom:-1px; width:14px; height:3px; margin-left:-7px; background:#42304455; border-radius:50% }
canvas { position:absolute; left:-40px; bottom:-40px; width:80px; height:80px; max-width:none; filter:drop-shadow(1px 2px 1px #22103433) }
</style>
