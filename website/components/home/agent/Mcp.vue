<script setup lang="ts">
/**
 * The MCP server's one rule, to try: before it writes, the screen turns amber
 * and waits for a person. Either answer leaves a key that asks again.
 */
const answer = ref<boolean>()
const state = computed(() => answer.value === undefined
  ? { title: 'Add the missing files?', body: 'Here is the plan. You decide.' }
  : answer.value
    ? { title: 'Done', body: 'It wrote exactly what the plan said.' }
    : { title: 'Later, then', body: 'Your files stay as they are.' })
const keys = useTemplateRef<HTMLElement>('keys')
/** The keys change with the answer, so the focus goes to the first of the new ones. */
function decide(to: boolean | undefined) {
  answer.value = to
  nextTick(() => keys.value?.querySelector('button')?.focus({ preventScroll: true }))
}
</script>

<template>
  <div
    class="lcd grid h-full min-h-72 content-between gap-6 p-6 sm:p-7"
    :class="{ 'lcd-warn': answer === undefined }"
  >
    <p class="flex items-center gap-2.5 font-mono text-sm text-(--lcd-ink)">
      <span class="pxled" />fix
    </p>
    <p
      class="grid gap-3"
      role="status"
    >
      <span class="px text-[2.6rem] leading-[0.9] text-balance">{{ state.title }}</span>
      <span class="text-base text-(--lcd-ink)">{{ state.body }}</span>
    </p>
    <span
      ref="keys"
      class="flex gap-4 px-0.5"
    >
      <template v-if="answer === undefined">
        <button
          type="button"
          class="k k-lcd k-lcd-on"
          @click="decide(true)"
        >Allow</button>
        <button
          type="button"
          class="k k-lcd"
          @click="decide(false)"
        >Not now</button>
      </template>
      <button
        v-else
        type="button"
        class="k k-lcd"
        @click="decide(undefined)"
      >Ask again</button>
    </span>
  </div>
</template>
