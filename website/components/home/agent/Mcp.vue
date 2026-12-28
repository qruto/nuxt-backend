<script setup lang="ts">
import { HOME_MCP_TOOLS } from '~~/shared/home'

/**
 * The MCP server's one rule, to try: call a tool that reads and it answers;
 * call one that writes and the screen turns amber and waits for a person.
 */
type Write = typeof HOME_MCP_TOOLS.writes[number]
const ASKS: Record<Write, string> = {
  fix: 'Add the missing files?',
  upgrade: 'Repair the setup and move your data?',
  env_push: 'Copy these variables to the deployment?',
}
const TOOLS = [...HOME_MCP_TOOLS.writes, ...HOME_MCP_TOOLS.reads]
const tool = ref<string>(TOOLS[0]!)
const asks = computed(() => ASKS[tool.value as Write] as string | undefined)
const answer = ref<boolean>()
const state = computed(() => !asks.value
  ? { tone: '', title: 'Answered', body: 'Reading is always open.' }
  : answer.value === undefined
    ? { tone: 'lcd-warn', title: asks.value, body: 'Here is the plan. You decide.' }
    : answer.value
      ? { tone: '', title: 'Allowed', body: 'It writes exactly what the plan says.' }
      : { tone: '', title: 'Later, then', body: 'Your files stay as they are.' })
function call(name: string) {
  tool.value = name
  answer.value = undefined
}
const keys = useTemplateRef<HTMLElement>('keys')
/** The two answers go once one is given, so the focus returns to the tool's key. */
function decide(yes: boolean) {
  answer.value = yes
  keys.value?.querySelector<HTMLElement>('[aria-pressed="true"]')?.focus({ preventScroll: true })
}
</script>

<template>
  <div class="grid h-full grid-rows-[1fr_auto] gap-4">
    <div
      class="lcd grid min-h-56 content-between gap-5 p-5"
      :class="state.tone"
    >
      <p class="flex items-center gap-2.5 font-mono text-sm text-(--lcd-ink)">
        <span class="pxled" />{{ tool }}
      </p>
      <p
        class="grid gap-2"
        role="status"
      >
        <span class="px text-3xl leading-[0.95] text-balance">{{ state.title }}</span>
        <span class="text-sm text-(--lcd-ink)">{{ state.body }}</span>
      </p>
      <span
        class="flex gap-2"
        :class="{ invisible: !asks || answer !== undefined }"
      >
        <button
          type="button"
          class="k k-xs k-go"
          @click="decide(true)"
        >Allow</button>
        <button
          type="button"
          class="k k-xs"
          @click="decide(false)"
        >Not now</button>
      </span>
    </div>
    <div
      ref="keys"
      class="flex content-start flex-wrap gap-2 px-1 pt-1"
      role="group"
      aria-label="Tools to call"
    >
      <button
        v-for="name in TOOLS"
        :key="name"
        type="button"
        class="k k-xs normal-case"
        :class="{ 'k-down': name === tool }"
        :aria-pressed="name === tool"
        @click="call(name)"
      >
        <span
          class="led"
          :class="name in ASKS ? 'led-warn' : 'led-ok'"
          aria-hidden="true"
        />{{ name }}
      </button>
    </div>
  </div>
</template>
