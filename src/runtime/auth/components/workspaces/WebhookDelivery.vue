<script setup lang="ts">
import { computed } from 'vue'
import { busyAttributes } from '../../../core/a11y'
import type { WebhookDeliveryProps } from '../../../parts'

/**
 * One delivery of `<WebhookSettings>`'s log: the event, when it was sent and
 * how it stands, and, once opened, every try of it and the text it sends.
 * Its button sends it again.
 */
defineOptions({ name: 'WebhookDelivery' })
const props = defineProps<WebhookDeliveryProps>()
defineEmits<{ resend: [] }>()
const { settings } = props
const { t } = settings.labels

const event = computed(() => settings.eventLabel(props.delivery.type))
const facts = computed(() => settings.deliveryFacts(props.delivery))
const tries = computed(() => settings.triesOf(props.delivery))
const isOpen = computed(() => props.log.opened.value === props.delivery.id)
const detailsId = computed(() => settings.partId(`delivery-${props.delivery.id}`))
/** The text as it is read best: JSON, indented. */
const body = computed(() => {
  const text = props.log.body.value
  return text ? JSON.stringify(JSON.parse(text), null, 2) : text
})
</script>

<template>
  <article
    data-webhook-log="delivery"
    :data-status="delivery.status"
  >
    <p data-webhook-log="delivery-head">
      <span data-webhook-log="delivery-event">{{ event }}</span>
      <span data-webhook-log="delivery-status">{{ facts.status }}</span>
      <span data-webhook-log="delivery-date">{{ facts.date }}</span>
    </p>
    <p
      v-if="facts.detail"
      data-webhook-log="delivery-detail"
    >
      {{ facts.detail }}
    </p>
    <div data-webhook-log="delivery-actions">
      <button
        data-webhook-log="details"
        type="button"
        :aria-expanded="isOpen"
        :aria-controls="isOpen ? detailsId : undefined"
        :aria-label="t('detailsNamed', { event, date: facts.date })"
        @click="log.open(isOpen ? null : delivery.id)"
      >
        {{ t('details') }}
      </button>
      <button
        v-if="!entry.off"
        data-webhook-log="resend"
        type="button"
        v-bind="busyAttributes(sending)"
        :aria-label="sending ? undefined : t('resendNamed', { event, date: facts.date })"
        @click="$emit('resend')"
      >
        {{ t(sending ? 'resending' : 'resend') }}
      </button>
    </div>
    <div
      v-if="isOpen"
      :id="detailsId"
      data-webhook-log="delivery-details"
    >
      <h4 data-webhook-log="details-title">
        {{ t('tries') }}
      </h4>
      <p
        v-if="tries.length === 0"
        data-webhook-log="no-tries"
      >
        {{ t('noTries') }}
      </p>
      <ol
        v-else
        data-webhook-log="tries"
      >
        <li
          v-for="attempt in tries"
          :key="attempt"
        >
          {{ attempt }}
        </li>
      </ol>
      <h4
        :id="`${detailsId}-body`"
        data-webhook-log="details-title"
      >
        {{ t('body') }}
      </h4>
      <!-- Long text scrolls in its own frame, which the keyboard reaches. -->
      <pre
        data-webhook-log="body"
        tabindex="0"
        :aria-labelledby="`${detailsId}-body`"
      >{{ body ?? t('bodyLoading') }}</pre>
    </div>
  </article>
</template>

<style src="./WebhookDelivery.css"></style>
