<script setup lang="ts">
defineProps<{distance:number; busy:boolean}>()
</script>
<template>
  <span aria-hidden="true" class="stretch" :class="{ running: busy }"
    :style="{ backgroundPositionX: distance < .4 ? '-576px' : distance < 1 ? '-432px' : '-480px' }" />
</template>
<style scoped>
.stretch { display:block; width:48px; height:40px; background:url('./assets/loading/cat.png'); image-rendering:pixelated }
.running { animation:run .8s steps(8) infinite }
@keyframes run { from { background-position-x:0 } to { background-position-x:-384px } }
</style>
