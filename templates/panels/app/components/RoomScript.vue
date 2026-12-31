<script setup lang="ts">
import { api } from '#backend/api'

/**
 * The writers' room's script: three panels written while you watch
 * (`backend.ai.stream`, backend/script.ts), each line in its own frame. The
 * address keeps the script's id, so it goes on after a reload. A finished one
 * becomes a strip like any other idea.
 */
const { errorMessage } = useLabels('errors')
const route = useRoute()
const script = useAiStream(
  { start: api.script.start, body: api.script.body },
  { streamId: () => typeof route.query.script === 'string' ? route.query.script : undefined },
)
const create = useMutation(api.strips.create)
const idea = ref('')
/** The idea of each script, by the script's id. This tab keeps them, never the address. */
const ideas = ref<Record<string, string>>({})
const KEPT = 'room-script-ideas'
onMounted(() => {
  ideas.value = JSON.parse(sessionStorage.getItem(KEPT) ?? '{}')
})
/** The idea the script on screen is for: the field may hold the next one. */
const written = computed(() => ideas.value[script.streamId.value ?? ''] ?? '')
const refusal = ref<string | null>(null)

/** One line a panel, without its number: the last one still grows. */
const panels = computed(() => {
  const lines = script.text.value.split('\n').map(line => line.replace(/^\s*\d\.\s*/, '').trim()).filter(Boolean)
  return [0, 1, 2].map(index => lines[index] ?? '')
})
const isWritten = computed(() => script.status.value === 'done' && Boolean(script.text.value && written.value))
/** Why there is no script: it was refused, or it stopped after it began, which charges nothing. */
const problem = computed(() => {
  if (refusal.value) return refusal.value
  return ['error', 'timeout'].includes(script.status.value) ? 'The script stopped halfway, and used no credits. Write it again.' : null
})

async function write() {
  refusal.value = null
  const asked = idea.value.trim()
  try {
    const id = await script.start({ idea: asked })
    ideas.value = { ...ideas.value, [id]: asked }
    sessionStorage.setItem(KEPT, JSON.stringify(ideas.value))
    await navigateTo({ query: { ...route.query, script: id } }, { replace: true })
  }
  catch (error) {
    refusal.value = errorMessage(error)
  }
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
    <div class="row">
      <h2 id="script-heading">
        Script
      </h2>
      <AiLabel v-if="script.text.value" />
    </div>
    <form
      class="row"
      @submit.prevent="write"
    >
      <label for="script-idea">Your idea</label>
      <input
        id="script-idea"
        v-model="idea"
        class="grow"
        maxlength="200"
        placeholder="A lighthouse is afraid of the dark"
        required
      >
      <button
        type="submit"
        :disabled="script.isStreaming.value"
      >
        {{ script.isStreaming.value ? 'Writing…' : 'Write the script' }}
      </button>
    </form>
    <ol
      class="panels script"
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
