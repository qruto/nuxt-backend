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
 * after it, raised a hair, because small letters stand low in their line. From a
 * tablet up a command in every manager's words is one line as long as its well
 * whichever is picked, so its size comes from how many letters it has (`--n`; one
 * is 0.4em wide); a shorter one keeps the size it is given. What
 * wraps starts under the command and not under its prompt. The well is cut in
 * whatever it stands on, the plate or the glass.
 */
const props = withDefaults(defineProps<{
  command: string | Record<PackageManager, string>
  name: string
  large?: boolean
}>(), { large: false })

const { pm } = usePackageManager()
/** The command as words, each in the parts it may break between: one form, or one for each manager. */
const forms = computed(() => (typeof props.command === 'string' ? [[undefined, props.command] as const] : Object.entries(props.command))
  .map(([name, command]) => ({ name, n: command.length, words: command.split(' ').map(word => word.split(/(?<=\/)/)) })))
const copied = computed(() => typeof props.command === 'string' ? runWith(pm.value, props.command) : props.command[pm.value])
</script>

<template>
  <div
    class="slot flex max-w-full items-center justify-between gap-4 p-(--gap) [--slot-r:calc(var(--r-sm)+var(--gap))]"
    :class="props.large
      ? 'ps-5 [--gap:10px] [--k-h:44px] sm:ps-6 sm:[--gap:12px] sm:[--k-h:48px]'
      : 'ps-4 [--gap:6px] [--k-h:34px]'"
  >
    <code
      class="flex min-w-0 text-start wrap-anywhere"
      :class="props.large ? 'px px-soft -translate-y-[0.045em] leading-[0.95]' : 'font-mono text-sm'"
    ><span
      class="pe-[0.5em] select-none"
      :class="props.large ? 'opacity-55' : 'text-(--ink-dim)'"
      aria-hidden="true"
    >$</span><span><span
      v-for="form in forms"
      :key="form.name"
      :data-pm-variant="form.name"
      :class="{ '@min-[36rem]:text-[length:calc((100cqw-7rem)/(var(--n)*0.405+1.8))]': props.large && form.name }"
      :style="props.large && form.name ? { '--n': form.n } : undefined"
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
    /></span></code>
    <CopyKey
      :text="copied"
      :name="props.name"
    />
  </div>
</template>
