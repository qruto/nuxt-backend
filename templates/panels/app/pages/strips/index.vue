<script setup lang="ts">
import { api } from '#backend/api'

// `auth: true` sends a visitor who is not signed in to the login page, and
// back here after.
definePageMeta({ auth: true })

// A signed-in read waits until the backend holds the session's token: on a
// page load the session is back a moment sooner, and asking then is refused.
const { isAuthenticated } = useAuth()
const strips = useQuery(api.strips.list, () => (isAuthenticated.value ? {} : 'skip'))
// The strips whose idea has the words typed, live. The search runs a moment
// after the last key: `searched` is the words it has, and until they are the
// ones typed, the page is still searching.
const term = ref('')
const { results, term: searched, isLoading, error: searchError } = useSearch(api.strips.find, term)
const isSearching = computed(() => term.value !== searched.value || isLoading.value)
const shown = computed(() => (searched.value.trim() ? results.value : strips.value))
// The demo's facts (backend/demo.ts): the canned ideas, and whether an idea
// of one's own needs a passkey sign-in. On the demo a canned idea is a free
// copy once drawn, and its button waits until then; elsewhere it is a
// suggestion, drawn like any other idea.
const demo = useQuery(api.demo.status, {})
// Ideas to fill the field with, behind a flag of Panels' own (the `flags`
// key of backend.ts): the admin console's Flags tab turns it on.
const ideaExamples = useFlag('ideaExamples')
const EXAMPLES = ['Two clouds argue about rain', 'A dragon works in a library', 'A snowman books a beach holiday']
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
    <section
      v-if="demo?.ideas.length"
      aria-labelledby="canned-heading"
    >
      <h2 id="canned-heading">
        Start from an idea
      </h2>
      <div class="row">
        <button
          v-for="canned in demo.ideas"
          :key="canned.id"
          type="button"
          :disabled="demo.demo && !canned.ready"
          @click="start({ ideaId: canned.id })"
        >
          {{ canned.idea }}{{ demo.demo && canned.ready ? ' (free)' : '' }}
        </button>
      </div>
    </section>
    <form
      class="row"
      @submit.prevent="start({ idea })"
    >
      <label for="idea">Idea for a new strip</label>
      <input
        id="idea"
        v-model="idea"
        placeholder="A cat learns to surf"
        required
        :aria-describedby="demo?.ownIdeaNeedsPasskey ? 'idea-passkey' : undefined"
      >
      <button
        type="submit"
        class="primary"
      >
        Start a strip
      </button>
      <p
        v-if="demo?.ownIdeaNeedsPasskey"
        id="idea-passkey"
        class="muted"
      >
        On the public demo, an idea of your own needs a passkey sign-in.
      </p>
      <p
        v-if="refusal"
        role="alert"
      >
        {{ refusal }}
      </p>
    </form>
    <div
      v-if="ideaExamples"
      class="row"
    >
      <span class="muted">Try:</span>
      <button
        v-for="example in EXAMPLES"
        :key="example"
        type="button"
        @click="idea = example"
      >
        {{ example }}
      </button>
    </div>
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
        {{ isSearching ? 'Searching…' : searched.trim() && !searchError && !results.length ? 'No strip has these words.' : '' }}
      </p>
      <p
        v-if="searchError"
        role="alert"
      >
        {{ errorMessage(searchError) }}
      </p>
    </div>
    <ul>
      <li
        v-for="strip in shown"
        :key="strip._id"
      >
        <NuxtLink :to="{ name: 'strips-id', params: { id: strip._id } }">
          {{ strip.idea }}
        </NuxtLink> · {{ strip.status }}
      </li>
    </ul>
  </div>
</template>
