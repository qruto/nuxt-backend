<script setup lang="ts">
import { type PackageManager, runWith } from '~~/shared/pm'

/**
 * A command in a well, and at its end the key that copies it (CopyKey). It is
 * written with `npx`, and shown and copied for the reader's package manager
 * (PmRun, shared/pm.ts), or it comes in every manager's own words (`SITE.starter`)
 * and CSS shows the reader's, as in a block of the docs; `name` says what it is
 * to a screen reader. The line
 * wraps where it does not fit and never clips, between words, so an option
 * such as `--agents` stays whole; an address too long for a phone breaks after a slash. `large` is for a screen: lit lettering as
 * large as the text around it says, a tone lighter than a title, the cursor
 * after it, raised a hair, because small letters stand low in their line. The well is cut in whatever it stands on, the plate or the glass.
 */
const props = withDefaults(defineProps<{
  command: string | Record<PackageManager, string>
  name: string
  large?: boolean
}>(), { large: false })

const { pm } = usePackageManager()
/** The command as words, each in the parts it may break between: one form, or one for each manager. */
const forms = computed(() => (typeof props.command === 'string' ? [[undefined, props.command] as const] : Object.entries(props.command))
  .map(([name, command]) => ({ name, words: command.split(' ').map(word => word.split(/(?<=\/)/)) })))
const copied = computed(() => typeof props.command === 'string' ? runWith(pm.value, props.command) : props.command[pm.value])
</script>

<template>
  <div
    class="slot flex max-w-full items-center justify-between gap-4 p-(--gap) [--slot-r:calc(var(--r-sm)+var(--gap))] in-[.lcd]:[--slot-r:var(--r-sm)]"
    :class="props.large
      ? 'ps-5 [--gap:10px] [--k-h:46px] sm:ps-7 sm:[--gap:12px] sm:[--k-h:50px]'
      : 'ps-4 [--gap:6px] [--k-h:34px]'"
  >
    <code
      class="min-w-0 text-start wrap-anywhere"
      :class="props.large ? 'px px-soft -translate-y-[0.045em] leading-[0.95]' : 'font-mono text-sm'"
    ><span
      class="select-none"
      :class="props.large ? 'opacity-55' : 'text-(--ink-dim)'"
      aria-hidden="true"
    >$ </span><span
      v-for="form in forms"
      :key="form.name"
      :data-pm-variant="form.name"
    ><template
      v-for="(word, index) in form.words"
      :key="index"
    >{{ index ? ' ' : '' }}<span :class="word.length > 1 ? 'sm:inline-block' : 'inline-block max-w-full'"><PmRun v-if="word[0] === 'npx'" /><template
      v-for="(part, step) in word"
      v-else
      :key="step"
    ><wbr v-if="step">{{ part }}</template></span></template></span><span
      v-if="props.large"
      class="caret"
      aria-hidden="true"
    /></code>
    <CopyKey
      :text="copied"
      :name="props.name"
    />
  </div>
</template>
