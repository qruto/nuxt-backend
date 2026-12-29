<script setup lang="ts">
import { useHydrated } from '../../../src/runtime/core/utils/hydrated'
import { useLastSignInState } from '../../../src/runtime/auth/utils/last-sign-in'
import { useStorageChoice } from '../../../src/runtime/auth/utils/storage-choice'

const method = useLastSignInState()
const choice = useStorageChoice()
const hydrated = useHydrated()

// What an integration that acts at once would act on.
if (import.meta.client) Object.assign(window, { firstChoice: choice.value ?? 'nothing' })
</script>

<template>
  <main>
    <p data-last-sign-in>
      {{ method ?? 'none' }}
    </p>
    <p data-storage-choice>
      {{ hydrated ? choice ?? 'nothing' : 'unknown' }}
    </p>
  </main>
</template>
