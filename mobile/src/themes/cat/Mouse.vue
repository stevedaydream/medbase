<template><span class="wheel" aria-hidden="true" /></template>
<style scoped>
.wheel { display:inline-block; flex:none; width:24px; height:24px; background:url('./assets/loading/mouse-wheel.png'); image-rendering:pixelated; animation:wheel .64s steps(8) infinite; }
@keyframes wheel { to { background-position-x:-192px } }
</style>
