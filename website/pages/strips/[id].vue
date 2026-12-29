<script setup lang="ts">
import { api } from '#backend/api'

definePageMeta({ auth: true })

const route = useRoute()
// Read on the server as the signed-in person, then live in the browser.
const { data: strip, error } = await useAsyncQuery(api.strips.get, () => ({ id: route.params.id as string }))
useSeoMeta({ title: () => strip.value?.idea ?? 'Strip' })
const { errorMessage } = useLabels('errors')
// Nobody reports a strip of their own: they can delete it.
const { user } = useAuth()
// On the demo a canned idea is a copy of panels drawn once (backend/demo.ts).
const demo = useQuery(api.demo.status, {})
</script>

<template>
  <div class="page">
    <template v-if="strip">
      <h1>{{ strip.idea }}</h1>
      <StripPhoto
        v-if="strip.status === 'draft'"
        :strip-id="strip._id"
        :photo-id="strip.photoId"
      />
      <p
        v-if="strip.status === 'draft' && demo?.demo && strip.ideaId"
        class="muted"
      >
        On the demo, this idea is copied from panels drawn once: a photo you add is not used.
      </p>
      <StripDrawing :strip="strip" />
      <ShareStrip
        v-if="strip.status === 'ready'"
        :strip-id="strip._id"
      />
      <StripViewers :strip-id="strip._id" />
      <ReportStrip
        v-if="user && user.id !== strip.authorId"
        :strip-id="strip._id"
      />
      <DeleteStrip
        v-if="strip.canDelete"
        :strip-id="strip._id"
        :idea="strip.idea"
      />
    </template>
    <template v-else-if="error">
      <h1>Strip</h1>
      <p role="alert">
        {{ errorMessage(error) }}
      </p>
    </template>
    <template v-else>
      <h1>No strip here</h1>
      <p>This strip is not in your workspace. It may be in another one of yours, or the link is wrong.</p>
      <p>
        <NuxtLink :to="{ name: 'strips' }">
          Back to your strips
        </NuxtLink>
      </p>
    </template>
  </div>
</template>
