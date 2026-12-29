<script setup lang="ts">
import type { PmVariant } from '~~/shared/pm-blocks'

/**
 * A bash block in every package manager: the `pm-code` block the build
 * wraps around a block whose commands convert (shared/pm-blocks.ts).
 * Its slot is the npm block as the page parsed it; `variants` carry the
 * other managers', each line as the tokens Shiki gave the npm text, so they
 * render in the npm block's colours. All of them render; CSS shows the one
 * `html[data-pm]` names (app.css), so a prerendered page shows the reader's
 * pick before it hydrates, and each copy button copies its own variant,
 * the one on screen. The reader picks once, in the header.
 */
const props = defineProps<{
  variants: PmVariant[]
  preClass?: string | string[]
}>()
</script>

<template>
  <div
    class="pm-code my-5"
    data-pm-code
  >
    <div data-pm-variant="npm">
      <slot />
    </div>
    <div
      v-for="variant in props.variants"
      :key="variant.pm"
      :data-pm-variant="variant.pm"
    >
      <ProsePre
        :code="variant.code"
        language="bash"
        :class="props.preClass"
      >
        <span
          v-for="(line, index) in variant.lines"
          :key="index"
          class="line"
        >
          <span
            v-for="([token, text], at) in line"
            :key="at"
            :class="token || undefined"
          >{{ text }}</span>
        </span>
      </ProsePre>
    </div>
  </div>
</template>
