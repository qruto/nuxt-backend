<script setup lang="ts">
import { api } from '#backend/api'

/**
 * The writers' room's vote, open to everyone: which idea Panels suggests
 * next. Each vote carries a proof that a person cast it (`useHumanCheck`),
 * which the deployment reads with `verifyHuman` (backend/votes.ts).
 */
const { data: ideas } = await useAsyncQuery(api.votes.list, {})
const cast = useAction(api.votes.cast)
const { token } = useHumanCheck()
const { errorMessage } = useLabels('errors')

const total = computed(() => (ideas.value ?? []).reduce((sum, { votes }) => sum + votes, 0))
const share = (votes: number) => (total.value ? Math.round(votes / total.value * 100) : 0)

const pending = ref<string | null>(null)
const voted = ref<string | null>(null)
const refusal = ref<string | null>(null)

async function vote(ideaId: string) {
  if (pending.value) return
  pending.value = ideaId
  refusal.value = null
  try {
    await cast({ ideaId, human: await token('vote', ideaId) })
    voted.value = ideaId
  }
  catch (error) {
    refusal.value = errorMessage(error)
  }
  finally {
    pending.value = null
  }
}
</script>

<template>
  <section aria-labelledby="vote-heading">
    <h2 id="vote-heading">
      What should Panels suggest next?
    </h2>
    <p class="muted">
      Open to everyone. A quiet check makes sure a person is voting.
    </p>
    <ul class="votes">
      <li
        v-for="{ id, idea, votes } in ideas"
        :key="id"
      >
        <button
          type="button"
          :aria-describedby="`vote-${id}`"
          :aria-busy="pending === id"
          @click="vote(id)"
        >
          {{ idea }}
        </button>
        <progress
          class="grow"
          max="100"
          :value="share(votes)"
          aria-hidden="true"
        />
        <span
          :id="`vote-${id}`"
          class="muted"
        >{{ votes }} {{ votes === 1 ? 'vote' : 'votes' }}</span>
      </li>
    </ul>
    <p
      role="status"
      class="muted"
    >
      {{ voted && !refusal ? 'Thanks, your vote is in.' : '' }}
    </p>
    <p
      v-if="refusal"
      role="alert"
    >
      {{ refusal }}
    </p>
  </section>
</template>
