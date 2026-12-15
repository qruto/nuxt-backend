<script setup lang="ts">
import { ref } from 'vue'
// `#backend/a11y`, which no test project resolves.
import { useActionState, useLiveRegion } from '../../../src/runtime/core/a11y'

// The headless page's example in an app's own component: `vue-tsc`
// (`pnpm typecheck`) checks that each `bind` spreads on a native element.

const props = defineProps<{ save: (title: string) => Promise<void> }>()
const title = ref('')
const action = useActionState(() => props.save(title.value), { busy: 'Saving…' })
const live = useLiveRegion()

async function submit() {
  await action.run()
  live.announce(action.error.value ? action.error.value.message : 'Title saved.', { alert: !!action.error.value })
}
</script>

<template>
  <div>
    <input
      v-model="title"
      aria-label="Strip title"
    >
    <button
      v-bind="action.bind"
      @click="submit"
    >
      {{ action.isPending.value ? 'Saving…' : 'Save title' }}
    </button>
    <p v-bind="live.bind" />
  </div>
</template>
