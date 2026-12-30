<script setup lang="ts">
import { AGENT_PROMPT } from '~~/shared/agent-prompt'

/**
 * The install as a coding agent takes it: the prompt in a well of the same
 * make as the command's (CommandLine.vue), so a reader sees what the key at its
 * end copies. The well shows the opening and copies the whole. `large` is for a
 * screen, as it is there: lit lettering as large as the text around it says.
 */
const props = withDefaults(defineProps<{ large?: boolean }>(), { large: false })
</script>

<template>
  <div
    class="slot flex max-w-full items-center justify-between gap-4 p-(--gap) [--slot-r:calc(var(--r-sm)+var(--gap))] in-[.lcd]:[--slot-r:var(--r-sm)]"
    :class="props.large
      ? 'ps-5 [--gap:9px] [--k-h:40px] sm:ps-7'
      : 'ps-5 [--gap:8px] [--k-h:40px]'"
  >
    <p
      class="line-clamp-2 min-w-0 text-start sm:line-clamp-1"
      :class="props.large ? 'px px-soft leading-[1.05]' : 'font-mono text-sm leading-relaxed text-(--ink-dim)'"
    >
      <span
        class="opacity-55 select-none"
        aria-hidden="true"
      >&gt; </span>{{ AGENT_PROMPT }}
    </p>
    <CopyKey
      :text="AGENT_PROMPT"
      name="prompt"
    />
  </div>
</template>
