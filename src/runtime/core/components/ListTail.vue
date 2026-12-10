<script setup lang="ts">
import { VNodes } from '../utils/vnodes'

/**
 * What a list puts after its rows: why it could not be read (an alert),
 * the footer, and one status, always there, that says what the busy pager
 * button waits for. The list's `error` and `footer` slots replace their
 * regions. `<PagedList>` and the admin lists end with it.
 *
 * @internal
 */
defineOptions({ name: 'ListTail' })
const props = defineProps<{
  /** The list's `data-*` family. */
  family: string
  /** The list's `error` and `footer` slots, when the app fills them. */
  slots: Partial<Record<'error' | 'footer', (context: never) => unknown>>
  /** What the slots receive. */
  context: object
  /** Why the list could not be read, in words, or `null`. */
  error: string | null
  /** What the status announces. */
  status: string
}>()
const hook = (value: string) => ({ [`data-${props.family}`]: value })
const slot = (name: keyof typeof props.slots) => props.slots[name] as ((context: object) => unknown) | undefined
</script>

<template>
  <template v-if="error">
    <VNodes
      v-if="slot('error')"
      :nodes="slot('error')!(context) as never"
    />
    <p
      v-else
      v-bind="hook('error')"
      role="alert"
    >
      {{ error }}
    </p>
  </template>
  <VNodes
    v-if="slot('footer')"
    :nodes="slot('footer')!(context) as never"
  />
  <p
    v-bind="hook('status')"
    role="status"
    aria-live="polite"
  >
    {{ status }}
  </p>
</template>
