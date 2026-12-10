<script setup lang="ts">
import PageFrame from '../shell/components/PageFrame.vue'
import { useLabels } from '../core/composables/use-labels'
import { usePricing } from '../billing/composables/use-pricing'

/**
 * The ready-made gifts page, registered by the module at `/gifts` (module
 * option `pages.gifts`) behind the page guard. The form that buys a gift
 * (`<GiftForm>`: a credit pack or a plan pass, for whom, with a note and a
 * day), then the gifts a person received, to claim into a workspace they
 * manage, and the gifts they sent, which they can resend, address to
 * someone else, date again or cancel until they are claimed
 * (`<GiftList>`). While billing is not launched on the deployment, it says
 * gifts open with the plans (the `gift.soon` label) and offers no form. An
 * app page at the same path replaces it: place `<GiftForm>` and
 * `<GiftList>` in it, or build it on `useGiftForm()` and `useGiftList()`.
 * Both render by name, so a component of the app's named `GiftForm` or
 * `GiftList` replaces it here too.
 * The heading and document title are the `gift.title` label.
 */
defineOptions({ name: 'BackendGiftsPage' })

const { t } = useLabels('gift')
const { launched } = usePricing({ actions: false })
</script>

<template>
  <PageFrame
    page="gifts"
    family="gift"
    :title="t('title')"
  >
    <p
      v-if="launched === false"
      data-gift="soon"
      role="status"
    >
      {{ t('soon') }}
    </p>
    <GiftForm v-if="launched !== false" />
    <GiftList />
  </PageFrame>
</template>
