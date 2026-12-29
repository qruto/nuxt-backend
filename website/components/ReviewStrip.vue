<script setup lang="ts">
import { api } from '#backend/api'

// A strip of any workspace, hidden or not, as an administrator reads it: the
// Reports tab links to the strip's own page, which shows this one to them.
const props = defineProps<{ stripId: string }>()
const { data: strip, error } = useAsyncQuery(api.strips.review, () => ({ id: props.stripId }))
const { errorMessage } = useLabels('errors')
</script>

<template>
  <!-- The error first: after a refusal, `strip` is empty, as it is while it loads. -->
  <template v-if="error">
    <h1>Strip</h1>
    <p role="alert">
      {{ errorMessage(error) }}
    </p>
  </template>
  <template v-else-if="strip">
    <h1>{{ strip.idea }}</h1>
    <p class="muted">
      You see this strip as an administrator.
      <template v-if="strip.hidden">
        It is hidden from everyone else.
      </template>
    </p>
    <img
      v-if="strip.photoUrl"
      :src="strip.photoUrl"
      alt="The photo this strip is drawn from"
      width="320"
    >
    <StripPanels :panels="strip.panels" />
  </template>
  <h1 v-else-if="strip === null">
    No strip here
  </h1>
  <template v-else>
    <h1>Strip</h1>
    <p
      class="muted"
      role="status"
    >
      Loading…
    </p>
  </template>
</template>
