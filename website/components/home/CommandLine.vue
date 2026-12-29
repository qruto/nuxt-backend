<script setup lang="ts">
import { runWith } from '~~/shared/pm'

/**
 * A command in a well, and at its end the key that copies it (CopyKey). It is
 * written with `npx`, and shown and copied for the reader's package manager
 * (PmRun, shared/pm.ts); `name` says what it is to a screen reader. The line
 * wraps where it does not fit and never clips, between words, so an option
 * such as `--agents` stays whole. `large` is for a screen: lit lettering as
 * large as the text around it says, a tone lighter than a title, the cursor
 * after it, raised a hair, because small letters stand low in their line. The well is cut in whatever it stands on, the plate or the glass.
 */
const props = withDefaults(defineProps<{
  command: string
  name: string
  large?: boolean
}>(), { large: false })

const { pm } = usePackageManager()
const words = computed(() => props.command.split(' '))
</script>

<template>
  <div
    class="slot flex max-w-full items-center justify-between gap-4 p-(--gap)"
    :class="props.large
      ? 'ps-5 [--gap:10px] [--k-h:46px] [--slot-r:20px] sm:ps-7 sm:[--gap:12px] sm:[--k-h:50px] sm:[--slot-r:22px]'
      : 'ps-4 [--gap:6px] [--k-h:34px] [--slot-r:14px]'"
  >
    <code
      class="min-w-0 text-start wrap-anywhere"
      :class="props.large ? 'px px-soft -translate-y-[0.045em] leading-[0.95]' : 'font-mono text-sm'"
    ><span
      class="select-none"
      :class="props.large ? 'opacity-55' : 'text-(--ink-dim)'"
      aria-hidden="true"
    >$ </span><template
      v-for="(word, index) in words"
      :key="index"
    >{{ index ? ' ' : '' }}<span class="inline-block max-w-full"><PmRun v-if="word === 'npx'" /><template v-else>{{ word }}</template></span></template><span
      v-if="props.large"
      class="caret"
      aria-hidden="true"
    /></code>
    <CopyKey
      :text="runWith(pm, props.command)"
      :name="props.name"
    />
  </div>
</template>
