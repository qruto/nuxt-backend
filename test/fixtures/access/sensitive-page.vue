<!-- A signed-in page with a sensitive action, for test/e2e/starter.test.ts, which mounts it at /sensitive. -->
<script setup lang="ts">
import { ConvexError } from 'convex/values'
import { useReauthentication } from '#imports'

// What an app's page with a sensitive action looks like: no dialog of its
// own. The action stands for one the server refuses until the person signed
// in again.
const { withReauthentication } = useReauthentication()
const remove = () => withReauthentication(async () => {
  throw new ConvexError({ code: 'reauthentication_required' })
}).catch(() => {})
</script>

<template>
  <button
    type="button"
    data-sensitive
    @click="remove"
  >
    Remove
  </button>
</template>
