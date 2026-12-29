<script setup lang="ts">
import type { HomeFeature } from '~~/shared/home'

/**
 * The instrument of a feature (shared/home.ts), by its capability. The page
 * is served with every screen drawn, and an instrument's script loads as
 * the reader comes near it: early enough to clear its screen out of sight
 * and play as it scrolls in (usePlayOnce).
 */
const props = defineProps<{ capability: HomeFeature['capability'] }>()
</script>

<template>
  <LazyHomeInstrumentAuth
    v-if="props.capability === 'auth'"
    :hydrate-on-visible="{ rootMargin: '300px' }"
  />
  <LazyHomeInstrumentBilling
    v-else-if="props.capability === 'billing'"
    :hydrate-on-visible="{ rootMargin: '300px' }"
  />
  <LazyHomeInstrumentData
    v-else-if="props.capability === 'data'"
    :hydrate-on-visible="{ rootMargin: '300px' }"
  />
  <LazyHomeInstrumentAi
    v-else-if="props.capability === 'ai'"
    :hydrate-on-visible="{ rootMargin: '300px' }"
  />
  <LazyHomeInstrumentEmail
    v-else-if="props.capability === 'email'"
    :hydrate-on-visible="{ rootMargin: '300px' }"
  />
  <LazyHomeInstrumentFlags
    v-else
    :hydrate-on-visible="{ rootMargin: '300px' }"
  />
</template>
