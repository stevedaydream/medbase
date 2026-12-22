<script setup lang="ts">
const paths = {
  sets: 'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z',
  items: 'M3 12l9-9h9v9l-9 9z M16 8h1',
  care: 'M9 3h6v6h6v6h-6v6H9v-6H3V9h6z',
  user: 'M16 7a4 4 0 1 1-8 0a4 4 0 1 1 8 0 M4 21v-2q0-6 8-6t8 6v2',
  calendar: 'M3 5h18v16H3z M3 10h18 M8 3v4 M16 3v4',
  memo: 'M5 2h10l4 4v16H5z M9 11h6 M9 16h5',
  docs: 'M3 5h18v14H3z M7 15V9l3 3 3-3v6 M17 10v4',
  book: 'M2 5q5-2 10 1 5-3 10-1v15q-5-2-10 0-5-2-10 0z M12 6v14',
  ai: 'M12 2q1 9 10 10-9 1-10 10-1-9-10-10 9-1 10-10z',
  folder: 'M3 7h7l2 2h9v11H3z',
  search: 'M17 10a7 7 0 1 1-14 0a7 7 0 1 1 14 0 M15 15l6 6',
  home: 'M3 11l9-8 9 8v10h-6v-7H9v7H3z',
  more: 'M4 12h1 M11 12h1 M18 12h1',
  pin: 'M16 3l5 5-4 1-3 3v4l-2 2-6-6 2-2h4l3-3z M9 15l-6 6',
  keyboard: 'M2 5h20v14H2z M6 10h.2 M10 10h.2 M14 10h.2 M18 10h.2 M8 15h8',
  data: 'M3 6a9 3 0 1 0 18 0a9 3 0 1 0-18 0v12a9 3 0 0 0 18 0V6 M3 12a9 3 0 0 0 18 0',
  settings: 'M3 7h5m4 0h9 M3 17h10m4 0h4 M8 5h4v4H8z M13 15h4v4h-4z',
  alert: 'M12 2L1 21h22z M12 9v5 M12 17v.2',
}
defineProps<{ name: keyof typeof paths }>()
</script>

<template>
  <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none"
    stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" class="shrink-0">
    <path :d="paths[name]" />
  </svg>
</template>
