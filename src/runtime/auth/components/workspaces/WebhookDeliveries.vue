<script setup lang="ts">
import { computed, nextTick, ref, shallowRef, watch } from 'vue'
import { busyAttributes } from '../../../core/a11y'
import PagedList from '../../../core/components/PagedList.vue'
import { focusDropped, returnFocus } from '../../../core/utils/focus-return'
import { usePageTurns } from '../../../core/utils/page-turns'
import type { WebhookDeliveriesProps } from '../../../parts'
import { useWebhookDeliveries } from '../../composables/use-webhook-deliveries'

/**
 * What was sent to one webhook of `<WebhookSettings>` in the last 30 days, a
 * page at a time: everything, or only what failed, which one button sends
 * again.
 */
defineOptions({ name: 'WebhookDeliveries' })
const props = defineProps<WebhookDeliveriesProps>()
const { t, errorMessage } = props.settings.labels

const onlyFailed = ref(false)
const log = useWebhookDeliveries({ webhookId: () => props.entry.id, status: () => (onlyFailed.value ? 'failed' : undefined) })
const pages = usePageTurns(log, 'webhook-log')
const items = computed(() => log.deliveries.value ?? [])
const firstLoad = computed(() => log.isLoading.value && log.deliveries.value === undefined)
const isEmpty = computed(() => log.deliveries.value?.length === 0 && !log.error.value)

const root = ref<HTMLElement | null>(null)
/** What is being sent again: a delivery's id, or `failed` for all that failed. */
const sending = shallowRef<string | null>(null)
const said = ref<'resent' | 'resentFailed' | null>(null)

/** Send again, one press at a time. A refusal is the log's `error`, which the list shows. */
async function resend(what: string): Promise<void> {
  if (sending.value) return
  sending.value = what
  said.value = null
  const isAll = what === 'failed'
  await (isAll ? log.replayFailed() : log.replay(what)).then(() => (said.value = isAll ? 'resentFailed' : 'resent'), () => {})
  sending.value = null
}
// What went again leaves the list of what failed, and the pressed button with it.
watch([said, items], async () => {
  await nextTick()
  if (said.value && focusDropped()) returnFocus(root.value?.querySelector<HTMLElement>('[data-webhook-log="message"]'))
})
</script>

<template>
  <div
    ref="root"
    data-webhook-log="root"
    role="group"
    :aria-label="t('logNamed', { name: settings.nameOf(entry) })"
    :aria-busy="log.isLoading.value || sending !== null ? 'true' : undefined"
  >
    <div data-webhook-log="head">
      <label data-webhook-log="filter">
        {{ t('filter') }}
        <select
          v-model="onlyFailed"
          data-webhook-log="input-filter"
        >
          <option :value="false">
            {{ t('filters.all') }}
          </option>
          <option :value="true">
            {{ t('filters.failed') }}
          </option>
        </select>
      </label>
      <button
        v-if="onlyFailed && items.length > 0 && !entry.off"
        data-webhook-log="resend-failed"
        type="button"
        v-bind="busyAttributes(sending === 'failed')"
        @click="resend('failed')"
      >
        {{ t(sending === 'failed' ? 'resending' : 'resendFailed') }}
      </button>
    </div>
    <p
      v-if="said"
      data-webhook-log="message"
      role="status"
      aria-live="polite"
      tabindex="-1"
    >
      {{ t(said) }}
    </p>
    <PagedList
      family="webhook-log"
      :slots="{}"
      :context="{}"
      :items="items"
      :first-load="firstLoad"
      :empty="isEmpty"
      :error="log.error.value ? errorMessage(log.error.value) : null"
      :status="pages.turning.value ? t('pageLoading') : ''"
      :pages="pages"
      :words="{ loading: t('logLoading'), empty: t(onlyFailed ? 'logEmptyFailed' : 'logEmpty'), newer: t('newer'), older: t('older'), pageLoading: t('pageLoading') }"
    >
      <template #item="{ item }">
        <WebhookDelivery
          :settings="settings"
          :entry="entry"
          :log="log"
          :delivery="item"
          :sending="sending === item.id"
          @resend="resend(item.id)"
        />
      </template>
    </PagedList>
  </div>
</template>

<style src="./WebhookDeliveries.css"></style>
