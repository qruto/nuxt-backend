<script setup lang="ts">
import type { LabelGroupOverrides } from '../../core/composables/use-labels'
import { useLegalVersion } from '../composables/use-legal'

/**
 * Prints the version of one of your documents, such as the terms. The
 * version is the one `defineBackend({ account: { consents } })` declares in
 * `backend/backend.ts`, which the consent ledger records when someone
 * agrees. Raise it there, and every page that prints it follows, a Content
 * page included, because it's registered globally for Markdown. It renders
 * nothing until the deployment answers, or for a kind the backend doesn't
 * declare, which it marks in development. To write your own markup, use
 * `useLegalVersion`.
 *
 * @example
 * ```md
 * Version :legal-version{kind="privacy"}
 * ```
 */
defineOptions({ name: 'LegalVersion' })

const props = defineProps<{
  /** The consent kind whose version to print: `privacy`, `terms`, or a kind of yours. */
  kind: string
  /** Copy for the development mark, over `appConfig.backend.labels.legal` and the translations. */
  labels?: LabelGroupOverrides<'legal'>
}>()

const { text, unsetNote } = useLegalVersion(() => props.kind, { labels: () => props.labels })
</script>

<template>
  <span
    v-if="text"
    data-backend
    data-legal="version"
    :data-kind="kind"
  >{{ text }}</span>
  <mark
    v-else-if="unsetNote"
    data-backend
    data-legal="version-unset"
    :data-kind="kind"
  >{{ unsetNote }}</mark>
</template>
