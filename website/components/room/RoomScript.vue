<script setup lang="ts">
import { api } from '#backend/api'

/**
 * The writers' room's script: three panels written while you watch
 * (`backend.ai.stream`, backend/script.ts), each line in its own frame. A
 * finished script becomes a strip like any other idea.
 */
const errorMessage = useRoomErrors()
const script = useAiStream({ start: api.script.start, body: api.script.body })
const create = useMutation(api.strips.create)
const idea = ref('')
/** The idea the script on screen is for: the field may hold the next one. */
const written = ref('')
const refusal = ref<string | null>(null)

/** One line a panel, without its number: the last one still grows. */
const panels = computed(() => {
  const lines = script.text.value.split('\n').map(line => line.replace(/^\s*\d\.\s*/, '').trim()).filter(Boolean)
  return [0, 1, 2].map(index => lines[index] ?? '')
})
const isWritten = computed(() => script.status.value === 'done' && Boolean(script.text.value))
/** Why there is no script: it stopped after it began, which charges nothing, or it was refused before. */
const problem = computed(() => {
  if (refusal.value || !script.error.value) return refusal.value
  return script.streamId.value ? 'The script stopped halfway, and used no credits. Write it again.' : errorMessage(script.error.value)
})

async function write() {
  refusal.value = null
  written.value = idea.value.trim()
  // Its refusal is `script.error`.
  await script.start({ idea: written.value }).catch(() => {})
}

async function draw() {
  refusal.value = null
  try {
    const id = await create({ idea: written.value })
    await navigateTo({ name: 'strips-id', params: { id } })
  }
  catch (error) {
    refusal.value = errorMessage(error)
  }
}
</script>

<template>
  <section aria-labelledby="script-heading">
    <div class="flex w-full flex-wrap items-center gap-3">
      <h2 id="script-heading">
        Script
      </h2>
      <AiLabel v-if="script.text.value" />
    </div>
    <form
      class="flex w-full flex-wrap items-end gap-2"
      @submit.prevent="write"
    >
      <label class="grid min-w-0 flex-1 basis-60 gap-1">
        Your idea
        <input
          v-model="idea"
          maxlength="200"
          placeholder="A lighthouse is afraid of the dark"
          required
        >
      </label>
      <button
        type="submit"
        :disabled="script.isStreaming.value"
      >
        {{ script.isStreaming.value ? 'Writing…' : 'Write the script' }}
      </button>
    </form>
    <ol
      class="room-panels"
      :aria-busy="script.isStreaming.value"
    >
      <li
        v-for="(line, index) in panels"
        :key="index"
      >
        <span class="muted">Panel {{ index + 1 }}</span>
        <p>{{ line }}</p>
      </li>
    </ol>
    <p
      v-if="problem"
      role="alert"
    >
      {{ problem }}
    </p>
    <button
      v-if="isWritten"
      type="button"
      @click="draw"
    >
      Start this strip
    </button>
  </section>
</template>
