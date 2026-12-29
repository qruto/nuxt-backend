<script setup lang="ts">
import { api } from '#backend/api'

/**
 * The writers' room's library: a workspace's notes, found by meaning
 * (`backend.ai.knowledge`, backend/library.ts). The plan says how many it
 * keeps: the `notes` quota.
 */
const errorMessage = useRoomErrors()
const pricing = usePagePath('pricing')
const documents = useQuery(api.library.documents, { paginationOpts: { numItems: 50, cursor: null } })
const notes = computed(() => documents.value?.page)

const { quota, remaining } = useFeatures()
const kept = computed(() => quota('notes'))
const isFull = computed(() => kept.value !== undefined && remaining('notes') < 1)

const add = useMutation(api.library.add)
const remove = useMutation(api.library.remove)
const search = useAction(api.library.search)
const refusal = ref<string | null>(null)
const isPending = ref(false)

/** Run one call at a time, and say why when it is refused. */
async function run(call: () => Promise<unknown>) {
  if (isPending.value) return
  isPending.value = true
  refusal.value = null
  try {
    await call()
  }
  catch (error) {
    refusal.value = errorMessage(error)
  }
  finally {
    isPending.value = false
  }
}

const title = ref('')
const text = ref('')
const keep = () => run(async () => {
  await add({ title: title.value, text: text.value })
  title.value = ''
  text.value = ''
})

const question = ref('')
const passages = ref<Awaited<ReturnType<typeof search>>['passages'] | null>(null)
const find = () => run(async () => {
  passages.value = null
  passages.value = (await search({ query: question.value, limit: 2 })).passages
})
</script>

<template>
  <section aria-labelledby="library-heading">
    <div class="flex w-full flex-wrap items-baseline gap-x-3">
      <h2 id="library-heading">
        Your notes
      </h2>
      <p
        v-if="kept"
        class="muted ml-auto tabular-nums"
      >
        {{ kept.limit === 'unlimited' ? `${kept.used} kept` : `${kept.used} of ${kept.limit}` }}
      </p>
    </div>
    <p class="muted">
      Characters, places, running jokes. The helper reads the closest ones before it answers.
    </p>
    <ul v-if="notes?.length">
      <li
        v-for="note in notes"
        :key="note.id"
      >
        <span class="min-w-0 flex-1 truncate font-semibold">{{ note.title }}</span>
        <span
          v-if="note.status !== 'ready'"
          class="muted"
        >{{ note.status === 'pending' ? 'Reading…' : 'Could not be read' }}</span>
        <button
          type="button"
          class="room-quiet"
          :aria-label="`Remove the note: ${note.title}`"
          @click="run(() => remove({ documentId: note.id }))"
        >
          Remove
        </button>
      </li>
    </ul>
    <form
      v-if="notes?.length"
      class="flex w-full flex-wrap items-end gap-2"
      @submit.prevent="find"
    >
      <label class="grid min-w-0 flex-1 gap-1">
        Ask your notes
        <input
          v-model="question"
          type="search"
          maxlength="200"
          placeholder="Who runs the café?"
          required
        >
      </label>
      <button
        type="submit"
        :disabled="isPending"
      >
        Find
      </button>
    </form>
    <div
      role="status"
      class="grid w-full gap-2 empty:hidden"
    >
      <p
        v-if="passages && !passages.length"
        class="muted"
      >
        Nothing close to that yet.
      </p>
      <template v-if="passages">
        <blockquote
          v-for="passage in passages"
          :key="passage.document.id + passage.text"
          class="room-passage"
        >
          <p>{{ passage.text }}</p>
          <footer class="muted">
            {{ passage.document.title }}, {{ Math.round(passage.score * 100) }}% close
          </footer>
        </blockquote>
      </template>
    </div>
    <p
      v-if="refusal"
      role="alert"
    >
      {{ refusal }}
    </p>
    <p
      v-if="isFull"
      class="muted"
    >
      Your plan's {{ kept?.limit }} places are taken.
      <NuxtLink
        v-if="pricing"
        :to="pricing"
      >
        Studio keeps as many as you like
      </NuxtLink>
    </p>
    <details v-else>
      <summary>Add a note</summary>
      <form @submit.prevent="keep">
        <label class="w-full">
          Title
          <input
            v-model="title"
            maxlength="120"
            placeholder="The pigeons"
            required
          >
        </label>
        <label class="w-full">
          Note
          <textarea
            v-model="text"
            rows="4"
            maxlength="5000"
            placeholder="Bea and Lou run a café on a roof. Lou never admits a mistake."
            required
          />
        </label>
        <button
          type="submit"
          :disabled="isPending"
        >
          Keep this note
        </button>
      </form>
    </details>
  </section>
</template>
