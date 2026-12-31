<script setup lang="ts">
import { type PackageManager, runWith } from '~~/shared/pm'

/**
 * A command in a well, and at its end the key that copies it (CopyKey). It is
 * written with `npx`, and shown and copied for the reader's package manager
 * (PmRun, shared/pm.ts), or it comes in every manager's own words (`SITE.starter`)
 * and CSS shows the reader's, as in a block of the docs; `name` says what it is
 * to a screen reader. The
 * command is one line and never breaks, as code on this site does not: where it
 * is longer than its well it scrolls sideways under the edge of the key's place,
 * a line that is there only then, and the key stays where it is
 * (plugins/code-scroll.client.ts). `large` is for a screen: lit lettering as
 * large as the text around it says, a tone lighter than a title, the cursor
 * after it, raised a hair, because small letters stand low in their line. From a
 * tablet up a command in every manager's words is one line as long as its well
 * whichever is picked, so its size comes from how many letters it has (`--n`; one
 * is 0.4em wide); a shorter one keeps the size it is given. The well is cut in
 * whatever it stands on, the plate or the glass.
 */
const props = withDefaults(defineProps<{
  command: string | Record<PackageManager, string>
  name: string
  large?: boolean
}>(), { large: false })

const { pm } = usePackageManager()
/** The command in one form, or one for each manager; `npx` is the word each has its own for. */
const forms = computed(() => (typeof props.command === 'string' ? [[undefined, props.command] as const] : Object.entries(props.command))
  .map(([name, command]) => ({ name, n: command.length, runs: command.startsWith('npx '), rest: command.replace(/^npx(?= )/, '') })))
const copied = computed(() => typeof props.command === 'string' ? runWith(pm.value, props.command) : props.command[pm.value])
</script>

<template>
  <div
    class="slot flex max-w-full items-stretch justify-between [--slot-r:calc(var(--r-sm)+var(--gap))]"
    :class="props.large
      ? '[--gap:10px] [--k-h:44px] [--start:20px] sm:[--start:24px] sm:[--gap:12px] sm:[--k-h:48px]'
      : '[--gap:6px] [--k-h:34px] [--start:16px]'"
  >
    <div
      class="flex min-w-0 grow items-center overflow-x-auto [contain:inline-size] overscroll-x-contain rounded-s-[inherit] border-(--rim) [scrollbar-width:thin] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-(--focus) [&[tabindex]]:border-e"
      data-sideways
    >
      <code
        class="block w-max shrink-0 ps-(--start) pe-4 text-start whitespace-nowrap @min-[36rem]:pe-1"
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
      ><PmRun v-if="form.runs" />{{ form.rest }}</span><span
        v-if="props.large"
        class="caret"
        aria-hidden="true"
      /></span></code>
    </div>
    <CopyKey
      class="m-(--gap) self-center"
      :text="copied"
      :name="props.name"
    />
  </div>
</template>
