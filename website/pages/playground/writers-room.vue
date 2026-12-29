<script setup lang="ts">
// The writers' room, the site's own page beside Panels' (which the tutorial
// builds): where a strip is planned before it is drawn. It shows what Panels
// does not use, each part a component of its own: a chat that reads the
// workspace's notes, a script streamed as it is written, and a vote open to
// everyone behind the bot check. The backend is helper.ts, library.ts,
// script.ts and votes.ts.
definePageMeta({ name: 'writers-room' })
useSeoMeta({ title: 'Writers\' room' })
const login = usePagePath('login')
</script>

<template>
  <div class="page">
    <header class="grid gap-3">
      <h1>Writers' room</h1>
      <p class="max-w-[58ch] text-(--ink-dim)">
        Plan a strip before it is drawn. Talk it through with a helper that knows your characters,
        read the script as it is written, and vote for the next idea.
      </p>
    </header>
    <Gate signed-in>
      <div class="room">
        <RoomChat />
        <RoomLibrary />
        <RoomScript />
      </div>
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
