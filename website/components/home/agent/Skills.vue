<script setup lang="ts">
import LISTS from '~~/shared/home-lists.json'
import { CAPABILITY_ICONS, SKILL_ICONS } from '~~/shared/pixels'

/**
 * The skills as a game draws them, a tree: the core one at its root, a wire
 * from it to each task's, and the wire to the one picked lit all the way.
 * Point at a task, or press it, and the signal runs out to it; the glass
 * under it, in the same socket, says what an agent knows once it has read
 * that skill.
 */
const NEAR = 4
const skills = LISTS.skills.map((skill, index) => {
  const label = skill.name.replace('nuxt-backend-', '')
  const near = index < NEAR
  return {
    ...skill,
    label,
    near,
    icon: (CAPABILITY_ICONS[label] ?? SKILL_ICONS[label])!,
    // Two rows on one rail: the near row stands between the far one's wires.
    x: near ? (index + 1) * 20 : (index - NEAR) * 20 + 10,
  }
})
/** From the root up to the rail, along it, and up to the task: the glass is 100 wide and 232 high. */
const wire = ({ x, near }: { x: number, near: boolean }) => `M50 196V176H${x}V${near ? 140 : 52}`
const at = ref(1)
const picked = computed(() => skills[at.value]!)
</script>

<template>
  <div class="socket h-full grid-cols-[minmax(0,1fr)] grid-rows-[auto_1fr]">
    <div
      class="lcd relative h-60"
      role="group"
      aria-label="Task skills"
    >
      <svg
        viewBox="0 0 100 232"
        preserveAspectRatio="none"
        class="absolute inset-0 size-full"
        fill="none"
        stroke="var(--ok-lit)"
        stroke-width="2"
        aria-hidden="true"
      >
        <path
          v-for="skill in skills"
          :key="skill.name"
          :d="wire(skill)"
          vector-effect="non-scaling-stroke"
          class="opacity-25"
        />
        <path
          :d="wire(picked)"
          vector-effect="non-scaling-stroke"
          class="opacity-90"
        />
        <path
          :key="at"
          :d="wire(picked)"
          class="trace stroke-(--lcd-ink)"
          pathLength="1"
          stroke-width="4"
          vector-effect="non-scaling-stroke"
        />
      </svg>
      <button
        v-for="(skill, index) in skills"
        :key="skill.name"
        type="button"
        class="absolute grid w-[19%] -translate-x-1/2 cursor-pointer justify-items-center gap-1 rounded-lg outline-offset-1 focus-visible:outline-2 focus-visible:outline-(--ok-lit)"
        :class="skill.near ? 'top-[98px]' : 'top-[10px]'"
        :style="{ left: `${skill.x}%` }"
        :aria-pressed="index === at"
        @click="at = index"
        @pointerenter="at = index"
      >
        <span
          class="grid size-10 place-items-center rounded-(--r-sm)"
          :class="index === at ? 'bg-linear-to-b from-(--go-hi) to-(--go-lo) shadow-[inset_0_1px_0_var(--go-rim),0_2px_0_var(--go-wall)] [--glyph:var(--go-ink)]' : '[background:var(--key-face)] shadow-(--key-shadow)'"
        ><HomePixels
          :icon="skill.icon"
          class="size-6"
        /></span>
        <span class="px rounded bg-(--lcd-ground) px-1 text-base leading-none">{{ skill.label }}</span>
      </button>
      <span class="px absolute inset-x-0 bottom-2.5 mx-auto w-fit rounded-lg bg-linear-to-b from-(--go-hi) to-(--go-lo) px-3.5 py-1.5 text-lg leading-none shadow-[inset_0_1px_0_var(--go-rim),0_2px_0_var(--go-wall)] [--glyph:var(--go-ink)] [--px-glow:none]">nuxt-backend</span>
    </div>
    <div class="lcd grid content-start gap-1.5 p-5">
      <p class="font-mono text-sm font-semibold wrap-anywhere">
        {{ picked.name }}
      </p>
      <p class="line-clamp-4 min-h-[4lh] text-sm leading-snug text-(--lcd-ink) first-letter:uppercase">
        {{ picked.covers }}.
      </p>
    </div>
  </div>
</template>
