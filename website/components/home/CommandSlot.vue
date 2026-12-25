<script setup lang="ts">
import { INSTALL_COMMAND } from '~~/shared/console'
import { runWith } from '~~/shared/pm'

/**
 * A command line, milled into the plate as a `slot-pill`, with a `k-xs`
 * key that copies it: the Quickstart's first command unless `command`
 * names another, and `name` says what it is to a screen reader. It is
 * written with `npx`, and shown and copied for the reader's package manager
 * (PmRun, shared/pm.ts). The line wraps where it does not fit and never
 * clips: it is the page's main call to action, and the closing plate
 * leaves it less room than the hero; a line breaks between words, so an
 * option such as `--agents` stays whole. The pill is as wide as its line
 * (`inline-flex`), so the closing plate's centred text centres it, and
 * a line that wraps reads from the start. The key keeps one width through
 * Copy, Copied and Failed, and a polite status tells a screen reader how
 * the copy went, once.
 */
const props = withDefaults(defineProps<{
  command?: string
  name?: string
}>(), { command: INSTALL_COMMAND, name: 'install command' })

const { pm } = usePackageManager()
const words = computed(() => props.command.split(' '))
const { state, copy } = useCopy()
const LABEL = { idle: 'Copy', copied: 'Copied', failed: 'Failed' } as const
const ICON = { idle: 'i-lucide-copy', copied: 'i-lucide-check', failed: 'i-lucide-x' } as const
const said = computed(() => ({
  idle: '',
  copied: `${props.name[0]!.toUpperCase()}${props.name.slice(1)} copied.`,
  failed: 'Could not copy. Select the command to copy it.',
})[state.value])
</script>

<template>
  <div class="slot slot-pill inline-flex max-w-full items-center gap-3 py-1.5 ps-5 pe-1.5">
    <code class="min-w-0 text-start font-mono text-sm wrap-anywhere"><span
      class="text-(--ink-dim) select-none"
      aria-hidden="true"
    >$ </span><template
      v-for="(word, index) in words"
      :key="index"
    >{{ index ? ' ' : '' }}<span class="inline-block max-w-full"><PmRun v-if="word === 'npx'" /><template v-else>{{ word }}</template></span></template></code>
    <button
      type="button"
      class="k k-xs ms-auto shrink-0"
      :class="{ 'k-err': state === 'failed' }"
      :aria-label="`Copy the ${props.name}`"
      @click="copy(runWith(pm, props.command))"
    >
      <UIcon
        :name="ICON[state]"
        class="size-3.5"
      />
      <span
        class="grid"
        aria-hidden="true"
      >
        <span
          v-for="(text, key) in LABEL"
          :key="key"
          class="[grid-area:1/1]"
          :class="{ invisible: key !== state }"
        >{{ text }}</span>
      </span>
    </button>
    <span
      class="sr-only"
      role="status"
    >{{ said }}</span>
  </div>
</template>
