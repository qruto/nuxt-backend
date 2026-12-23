<script setup lang="ts">
import { ref, useId } from 'vue'
import { type SentGiftView, useGiftList } from '../composables/use-gift-list'
import ConfirmDialog from '../../core/components/ConfirmDialog.vue'
import type { LabelGroupOverrides } from '../../core/composables/use-labels'
import { useConfirmation } from '../../core/utils/confirmation'
import { useOutcomeFocus } from '../../core/utils/focus-return'
import GiftReceived from './GiftReceived.vue'
import GiftSent from './GiftSent.vue'

/**
 * The gifts a person received, each to claim into a workspace they manage,
 * and the gifts they sent, each with what they can still do until it is
 * claimed: resend its notice, address it to someone else, date it again,
 * or cancel it for a refund, asked first and behind a recent sign-in. Its
 * words are the `gift` labels; the logic is `useGiftList()`.
 *
 * @example
 * ```vue
 * <GiftList />
 * ```
 */
defineOptions({ name: 'GiftList' })
const props = withDefaults(defineProps<{
  /** Copy for this list, over `appConfig.backend.labels.gift` and the translations. */
  labels?: LabelGroupOverrides<'gift'>
}>(), { labels: undefined })
defineSlots<Record<string, never>>()

const list = useGiftList({ labels: () => props.labels })
const { state, received, sent, workspaces, target, error, announcement, busy } = list
const { t } = list.labels
const uid = useId()
const id = (...parts: string[]) => [uid, ...parts].join('-')

// A claimed or canceled gift loses its buttons, in the answer or a moment
// later with the lists: focus moves to the sentence that says how it went.
const root = ref<HTMLElement | null>(null)
const status = ref<HTMLElement | null>(null)
const settling = ref<string | null>(null)
const open = (giftId: string) => received.value.some(gift => gift.id === giftId && gift.claimable) || sent.value.some(gift => gift.id === giftId && gift.canCancel)
const outcome = useOutcomeFocus(root, status, () => settling.value !== null && announcement.value !== '' && !open(settling.value))

function claim(giftId: string) {
  if (busy.value !== null) return
  outcome.remember()
  settling.value = giftId
  void list.claim(giftId)
}

// A cancel refunds the purchase at once, so it is asked first.
const confirmation = useConfirmation()
async function cancel(gift: SentGiftView) {
  if (busy.value !== null) return
  outcome.remember()
  if (!await confirmation.ask(t('cancelConfirm', { what: gift.what, recipient: gift.recipient }))) return
  settling.value = gift.id
  await list.cancel(gift.id)
}
</script>

<template>
  <div
    ref="root"
    data-backend
    data-gift="list"
    :data-state="state"
    :aria-busy="state === 'loading' || state === 'pending' || undefined"
  >
    <p
      v-if="state === 'loading'"
      data-gift="loading"
      role="status"
    >
      {{ t('loading') }}
    </p>
    <p
      ref="status"
      data-gift="status"
      role="status"
      aria-live="polite"
      tabindex="-1"
    >
      {{ announcement }}
    </p>
    <p
      v-if="error"
      data-gift="list-error"
      role="alert"
    >
      {{ error }}
    </p>

    <section
      data-gift="section"
      :aria-labelledby="id('received')"
    >
      <h2
        :id="id('received')"
        data-gift="section-title"
      >
        {{ t('receivedTitle') }}
      </h2>
      <p
        v-if="received.length === 0 && state !== 'error'"
        data-gift="empty"
      >
        {{ state === 'loading' ? '' : t('receivedEmpty') }}
      </p>
      <ul
        data-gift="entries"
      >
        <GiftReceived
          v-for="gift in received"
          :key="gift.id"
          v-model:target="target[gift.id]"
          :gift="gift"
          :workspaces="workspaces"
          :name-id="id(gift.id, 'what')"
          :busy="busy === gift.id"
          :t="t"
          @claim="claim(gift.id)"
        />
      </ul>
    </section>

    <section
      data-gift="section"
      :aria-labelledby="id('sent')"
    >
      <h2
        :id="id('sent')"
        data-gift="section-title"
      >
        {{ t('sentTitle') }}
      </h2>
      <p
        v-if="sent.length === 0 && state !== 'error'"
        data-gift="empty"
      >
        {{ state === 'loading' ? '' : t('sentEmpty') }}
      </p>
      <ul data-gift="entries">
        <GiftSent
          v-for="gift in sent"
          :key="gift.id"
          :gift="gift"
          :name-id="id(gift.id, 'what')"
          :hint-id="id('cancel-hint')"
          :busy="busy === gift.id"
          :any-busy="busy !== null"
          :change-recipient="email => list.changeRecipient(gift.id, email)"
          :reschedule="date => list.reschedule(gift.id, date)"
          :t="t"
          @resend="busy === null && list.resend(gift.id)"
          @cancel="cancel(gift)"
        />
      </ul>
      <p
        v-if="sent.some(gift => gift.canCancel)"
        :id="id('cancel-hint')"
        data-gift="hint"
      >
        {{ t('cancelHint') }}
      </p>
    </section>
    <ConfirmDialog
      :confirmation="confirmation"
      :accept-label="t('cancel')"
      :cancel-label="t('cancelKeep')"
    />
  </div>
</template>

<style src="./GiftList.css"></style>
