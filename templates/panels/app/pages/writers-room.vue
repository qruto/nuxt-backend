<script setup lang="ts">
// The writers' room: where a strip is planned before it is drawn. A chat that
// reads the workspace's notes, a script streamed as it is written, and a vote
// open to everyone behind the bot check, each a component of its own. The
// backend is helper.ts, library.ts, script.ts and votes.ts.
definePageMeta({ name: 'writers-room' })
useSeoMeta({ title: 'Writers\' room' })
const login = usePagePath('login')
</script>

<template>
  <div class="page">
    <header>
      <h1>Writers' room</h1>
      <p>
        Plan a strip before it is drawn. Talk it through with a helper that knows your characters,
        read the script as it is written, and vote for the next idea.
      </p>
    </header>
    <Gate signed-in>
      <RoomChat />
      <RoomLibrary />
      <RoomScript />
      <template #fallback>
        <section aria-labelledby="join-heading">
          <h2 id="join-heading">
            The helper, the script and your notes
          </h2>
          <p class="muted">
            They belong to your workspace, so they open once you sign in.
          </p>
          <NuxtLink
            v-if="login"
            :to="{ path: login, query: { redirect: $route.path } }"
            class="primary"
          >
            Sign in
          </NuxtLink>
        </section>
      </template>
    </Gate>
    <RoomVote />
  </div>
</template>
