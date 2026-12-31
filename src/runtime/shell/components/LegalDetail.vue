<script setup lang="ts">
import type { LabelGroupOverrides } from '../../core/composables/use-labels'
import { type LegalDetailField, useLegalDetail } from '../composables/use-legal'

/**
 * Prints one company detail from `appConfig.backend.legal`, such as the
 * address or the VAT line, inside a sentence of yours. The contact and the
 * data protection officer are links when they are an address or a URL, the
 * phone is a `tel:` link, and the mediator links to its site. You write a
 * detail once, and every page that names it says the same, a Content page
 * included, because it's registered globally for Markdown. An unset detail
 * renders nothing, and in development it marks the gap. To write your own
 * markup, use `useLegalDetail`.
 *
 * @example
 * ```md
 * The controller of your data is :legal-detail{field="company"},
 * :legal-detail{field="address"}. Registration: :legal-detail{field="registration"}.
 * ```
 */
defineOptions({ name: 'LegalDetail' })

const props = defineProps<{
  /** Which detail: `company`, `address`, `contact`, `dpo`, `phone`, `registration`, `capital`, `vat`, `director`, `host` or `mediator`. */
  field: LegalDetailField
  /** Copy for the development mark, over `appConfig.backend.labels.legal` and the translations. */
  labels?: LabelGroupOverrides<'legal'>
}>()

const detail = useLegalDetail(() => props.field, { labels: () => props.labels })
</script>

<template>
  <span
    v-if="detail.text"
    data-backend
    data-legal="detail"
    :data-field="field"
  ><a
    v-if="detail.href"
    data-legal="detail-link"
    :href="detail.href"
    :rel="detail.external ? 'noopener' : undefined"
    :target="detail.external ? '_blank' : undefined"
  >{{ detail.text }}</a><template v-else>{{ detail.text }}</template></span>
  <mark
    v-else-if="detail.unsetNote"
    data-backend
    data-legal="detail-unset"
    :data-field="field"
  >{{ detail.unsetNote }}</mark>
</template>
