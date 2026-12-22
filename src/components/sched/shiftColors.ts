import { colorOf } from "@/shared/sched/palette";

export function desktopShiftColors(key: string, dark: boolean) {
  const { bg, text } = colorOf(key);
  return dark
    ? { bg: `color-mix(in srgb, ${bg} 22%, var(--color-surface))`, text: bg }
    : { bg, text };
}
