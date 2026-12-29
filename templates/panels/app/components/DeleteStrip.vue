<script setup lang="ts">
import { api } from '#backend/api'
import type { Id } from '#backend/dataModel'

// Deletes a strip for good, once the reader opened it and pressed the button
// inside. The page shows it by `canDelete` (backend/strips.ts), and the server
// still refuses a strip that draws, or one that was reported.
const props = defineProps<{ stripId: Id<'strips'>, idea: string }>()
const remove = useMutation(api.strips.remove)
const { errorMessage } = useLabels('errors')
const pending = ref(false)
const refusal = ref<string | null>(null)

async function confirm() {
  if (pending.value) return
  pending.value = true
  refusal.value = null
  try {
    await remove({ id: props.stripId })
    // From the strip's own page back to the list; on the list it stays there.
    await navigateTo({ name: 'strips' })
  }
  catch (error) {
    refusal.value = errorMessage(error)
  }
  finally {
    pending.value = false
  }
}
</script>

<template>
  <details>
    <summary :aria-label="`Delete ${idea}`">
      Delete
    </summary>
    <form @submit.prevent="confirm">
      <p>This deletes the strip with its photo, its panels and its link, for everyone in the workspace. It can't be undone.</p>
      <button
        type="submit"
        :aria-disabled="pending || undefined"
      >
        Delete this strip
      </button>
      <p
        v-if="refusal"
        role="alert"
      >
        {{ refusal }}
      </p>
    </form>
  </details>
</template>
