<script setup lang="ts">
import { api } from '#backend/api'

// `auth: true` sends a visitor who is not signed in to the login page, and
// back here after.
definePageMeta({ auth: true })
useSeoMeta({ title: 'Strips' })

// Read on the server as the signed-in person, so the page arrives with its
// strips; the browser keeps the list live from there.
const { data: strips, error } = await useAsyncQuery(api.strips.list, {})
// The strips whose idea has the words typed, live. The search runs a moment
// after the last key: `searched` is the words it has, and until they are the
// ones typed, the page is still searching.
const term = ref('')
const { results, term: searched, isLoading, error: searchError } = useSearch(api.strips.find, term)
const isSearching = computed(() => term.value !== searched.value || isLoading.value)
const searchStatus = computed(() => {
  if (isSearching.value) return 'Searching…'
  return searched.value.trim() && !searchError.value && !results.value.length ? 'No strip has these words.' : ''
})
const shown = computed(() => (searched.value.trim() ? results.value : strips.value ?? []))
// Where a strip stands, in words. A strip in line, one that draws and one
// whose job stopped are all `queued`: its page tells them apart.
const STATUS = { draft: 'Draft', queued: 'Not ready yet', ready: 'Ready' }
/** The frames of a strip that wait for their picture: a card has three. */
const emptyFrames = (strip: { status: string, panels: unknown[] }) => (strip.status === 'ready' ? 0 : Math.max(0, 3 - strip.panels.length))
// The demo's facts (backend/demo.ts): the canned ideas, and whether an idea
// of one's own needs a passkey sign-in. On the demo a canned idea is a free
// copy once drawn, and its button waits until then; elsewhere it is a
// suggestion, drawn like any other idea.
const { data: demo } = useAsyncQuery(api.demo.status, {})
// More ideas, behind a flag of Panels' own (the `flags` key of backend.ts):
// the admin console's Flags tab turns it on. The demo has not drawn them.
const ideaExamples = useFlag('ideaExamples')
const EXAMPLES = ['Two clouds argue about rain', 'A dragon works in a library', 'A snowman books a beach holiday']
const examples = computed(() => (ideaExamples.value && !demo.value?.demo ? EXAMPLES : []))
const create = useMutation(api.strips.create)
// A refusal in the reader's language. `passkey_required` is Panels' own
// reason, so its sentence is Panels' own label (app.config.ts).
const { errorMessage } = useLabels('errors')
const idea = ref('')
const refusal = ref<string | null>(null)

async function start(args: { idea: string } | { ideaId: string }) {
  refusal.value = null
  try {
    const id = await create(args)
    idea.value = ''
    await navigateTo({ name: 'strips-id', params: { id } })
  }
  catch (error) {
    refusal.value = errorMessage(error)
  }
}
</script>

<template>
  <div class="page">
    <h1>Strips</h1>
    <ActivationChecklist />
    <section aria-labelledby="new-heading">
      <h2 id="new-heading">
        New strip
      </h2>
      <form
        class="row"
        @submit.prevent="start({ idea })"
      >
        <label for="idea">Your idea</label>
        <input
          id="idea"
          v-model="idea"
          class="grow"
          placeholder="An owl opens a night school"
          required
          :aria-describedby="demo?.ownIdeaNeedsPasskey ? 'idea-passkey' : undefined"
        >
        <button
          type="submit"
          class="primary"
        >
          Start a strip
        </button>
      </form>
      <p
        v-if="demo?.ownIdeaNeedsPasskey"
        id="idea-passkey"
        class="muted"
      >
        On the public demo, an idea of your own needs a passkey sign-in.
      </p>
      <template v-if="demo?.ideas.length">
        <p id="ideas">
          Or start from one of these:
        </p>
        <div
          class="row"
          role="group"
          aria-labelledby="ideas"
        >
          <button
            v-for="canned in demo.ideas"
            :key="canned.id"
            type="button"
            :disabled="demo.demo && !canned.ready"
            @click="start({ ideaId: canned.id })"
          >
            {{ canned.idea }}{{ demo.demo && canned.ready ? ' (free)' : '' }}
          </button>
          <button
            v-for="example in examples"
            :key="example"
            type="button"
            @click="start({ idea: example })"
          >
            {{ example }}
          </button>
        </div>
      </template>
      <p
        v-if="refusal"
        role="alert"
      >
        {{ refusal }}
      </p>
    </section>
    <div class="row">
      <label for="find">Find a strip</label>
      <input
        id="find"
        v-model="term"
        type="search"
      >
      <p
        class="muted"
        role="status"
      >
        {{ searchStatus }}
      </p>
      <p
        v-if="searchError"
        role="alert"
      >
        {{ errorMessage(searchError) }}
      </p>
    </div>
    <p
      v-if="error"
      role="alert"
    >
      {{ errorMessage(error) }}
    </p>
    <p
      v-else-if="strips?.length === 0"
      class="muted"
    >
      No strips here yet. Start the first one above.
    </p>
    <ul class="cards">
      <li
        v-for="strip in shown"
        :key="strip._id"
      >
        <NuxtLink
          class="card"
          :to="{ name: 'strips-id', params: { id: strip._id } }"
        >
          <span class="frames">
            <template
              v-for="panel in strip.panels"
              :key="panel.imageId"
            >
              <img
                v-if="panel.url"
                class="frame"
                :src="panel.url"
                alt=""
                loading="lazy"
              >
            </template>
            <span
              v-for="empty in emptyFrames(strip)"
              :key="empty"
              class="frame"
            />
          </span>
          <strong>{{ strip.idea }}</strong>
          <span class="muted">{{ STATUS[strip.status] }}</span>
        </NuxtLink>
        <DeleteStrip
          v-if="strip.canDelete"
          :strip-id="strip._id"
          :idea="strip.idea"
        />
      </li>
    </ul>
  </div>
</template>
