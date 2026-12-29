<script setup lang="ts">
import { COPY_ICONS } from '~~/shared/pixels'

/**
 * The one way to copy on this site: a small square key at the end of what it
 * copies, seated in the same well with the same gap on every side
 * (`--slot-r` and `--gap` are the well's), and on it two sheets drawn in
 * pixels. They turn into a tick, or a cross where the browser refuses. Under
 * its tick the key stays down and cannot be pressed: it has just done it. `name`
 * says what it copies to a screen reader, and a polite status how it went.
 */
defineOptions({ inheritAttrs: false })
const props = defineProps<{ text: string, name: string }>()
const { state, copy } = useCopy()
const copied = computed(() => state.value === 'copied')
const said = computed(() => ({
  idle: '',
  copied: `${props.name[0]!.toUpperCase()}${props.name.slice(1)} copied.`,
  failed: `Could not copy. Select the ${props.name} to copy it.`,
})[state.value])
</script>

<template>
  <button
    type="button"
    class="k w-[var(--k-h,40px)] shrink-0 px-0! [--k-r:calc(var(--slot-r)-var(--gap))]"
    :class="{ 'k-down pointer-events-none': copied }"
    :aria-disabled="copied || undefined"
    :aria-label="`Copy the ${props.name}`"
    v-bind="$attrs"
    @click="copied || copy(props.text)"
  >
    <HomePixels
      :icon="COPY_ICONS[state]"
      class="size-[44%] [--glyph:currentColor]"
    />
  </button>
  <span
    class="sr-only"
    role="status"
  >{{ said }}</span>
</template>
