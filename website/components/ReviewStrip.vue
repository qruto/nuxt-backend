<script setup lang="ts">
import { api } from '#backend/api'

// A strip that is not in the reader's workspace. An administrator still reads
// it, because the Reports tab links here; anyone else gets the slot.
const props = defineProps<{ stripId: string }>()
const { isAdmin } = useAuth()
const strip = useQuery(api.strips.review, () => (isAdmin.value ? { id: props.stripId } : 'skip'))
</script>

<template>
  <template v-if="strip">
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
  <slot v-else-if="!isAdmin || strip === null" />
</template>
