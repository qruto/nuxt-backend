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
    class="slot flex max-w-full items-center justify-between gap-4 p-(--gap) [--slot-r:calc(var(--r-sm)+var(--gap))]"
    :class="props.large
      ? 'ps-5 [--gap:10px] [--k-h:44px] sm:ps-6 sm:[--gap:12px] sm:[--k-h:48px]'
      : 'ps-5 [--gap:8px] [--k-h:40px]'"
  >
    <p
      class="min-w-0 text-start"
      :class="props.large ? 'line-clamp-1 px px-soft leading-[1.05]' : 'line-clamp-2 font-mono text-sm sm:line-clamp-1 leading-relaxed text-(--ink-dim)'"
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
