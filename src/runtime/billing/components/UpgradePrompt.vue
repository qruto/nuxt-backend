<script setup lang="ts">
import { computed } from 'vue'
import type { BackendLabels, LabelOverrides } from '../../core/composables/use-labels'
import { useUpgradePrompt } from '../composables/use-upgrade-prompt'
import { offerNames } from '../utils/upgrade-offer'
import { SingleRoot } from '../../core/utils/vnodes'
import type { UpgradePromptSlotContext, UpgradePromptSlots } from './upgrade-prompt'

/**
 * What a person sees when their plan lacks a feature: the plans that include
 * it, the packs that sell it for good, and a link to one. It names the plans
 * on sale that include the feature, in pricing order, and links to the first
 * of them on the pricing page (`/pricing?plan=<key>`), or with none to the
 * first pack (`/pricing?pack=<key>`). They come from the catalog
 * (`usePricing`, by each one's `featureKeys`), so they are exactly the ones
 * the server's `requireFeature` names. A workspace member who manages no
 * billing gets no link, and is told to ask an owner or admin instead. To
 * write your own markup, use `useUpgradePrompt`.
 *
 * A `feature_required` refusal's own `plans` and `packs` can go into the props
 * of the same names as they are.
 *
 * Use it as the `fallback` of `<Gate feature>`: the gate decides whether the
 * feature is there, and the prompt says how to get it. Style it by its
 * `data-upgrade` attributes, or fill the slot of a region.
 *
 * With `cooldown` (ms) it offers "Not now". Once dismissed it stays hidden
 * that long, per feature for the signed-in person, kept in this browser.
 * Only the prompt waits: the gate stays locked, and the server still refuses
 * with `feature_required`. A prompt without `cooldown`, such as one shown
 * for a refusal of a click the person made, always shows.
 *
 * @example
 * ```vue
 * <Gate feature="reports">
 *   <ReportsPanel />
 *   <template #fallback><UpgradePrompt feature="reports" /></template>
 * </Gate>
 * ```
 */
defineOptions({ name: 'UpgradePrompt' })

const props = withDefaults(defineProps<{
  /** The feature to unlock, by its catalog key: the prompt offers the plans on sale that include it. */
  feature?: string
  /**
   * The plans to offer instead, by catalog key, such as a `feature_required`
   * refusal's `data.plans`. Shown in pricing order, and only while on sale.
   */
  plans?: string[]
  /** The packs to offer instead, by catalog key, such as the same refusal's `data.packs`. */
  packs?: string[]
  /** Copy for this prompt, over `appConfig.backend.labels.upgrade` and the translations. */
  labels?: LabelOverrides<BackendLabels['upgrade']>
  /**
   * How long the prompt stays hidden after "Not now", in milliseconds: it
   * offers the dismiss only with one. Counted per feature (or per the
   * `plans` named) for the signed-in person.
   */
  cooldown?: number
}>(), { feature: undefined, plans: undefined, packs: undefined, labels: undefined, cooldown: undefined })
const emit = defineEmits({
  /** "Not now": the prompt hides for `cooldown`. */
  dismissed: () => true,
})
defineSlots<UpgradePromptSlots>()

const offer = useUpgradePrompt({
  feature: () => props.feature,
  plans: () => props.plans,
  packs: () => props.packs,
  cooldown: () => props.cooldown,
  labels: () => props.labels,
  onDismissed: () => emit('dismissed'),
})
const { t, locale } = offer.labels
const { dismiss } = offer
const cooled = offer.isHidden
const context = computed<UpgradePromptSlotContext>(() => ({
  feature: props.feature,
  plans: offer.plans.value,
  plan: offer.plan.value,
  packs: offer.packs.value,
  pack: offer.pack.value,
  href: offer.href.value,
  canManage: offer.canManage.value,
  isLoading: offer.isLoading.value,
}))
</script>

<template>
  <SingleRoot v-if="!cooled">
    <slot v-bind="context">
      <div
        data-backend
        data-upgrade="root"
        :aria-busy="context.isLoading ? 'true' : undefined"
        :data-loading="context.isLoading ? '' : undefined"
      >
        <slot
          name="message"
          v-bind="context"
        >
          <!-- A polite status: the plans it names arrive after it shows. -->
          <p
            data-upgrade="message"
            role="status"
          >
            {{ t('message') }}<template v-if="context.plans.length > 0">
              {{ ' ' }}{{ t('availableOn', { plans: offerNames(context.plans, locale) }) }}
            </template><template v-if="context.packs.length > 0">
              {{ ' ' }}{{ t('availableOnce', { packs: offerNames(context.packs, locale) }) }}
            </template>
          </p>
        </slot>
        <template v-if="context.canManage && context.href">
          <slot
            name="action"
            v-bind="context"
          >
            <a
              data-upgrade="action"
              :href="context.href"
            >{{ context.plan ? t('upgrade', { plan: context.plan.name }) : context.pack ? t('buy', { pack: context.pack.name }) : t('seePlans') }}</a>
          </slot>
        </template>
        <p
          v-else-if="!context.canManage"
          data-upgrade="note"
        >
          {{ t('askManager') }}
        </p>
        <button
          v-if="cooldown !== undefined"
          data-upgrade="dismiss"
          type="button"
          @click="dismiss"
        >
          {{ t('dismiss') }}
        </button>
      </div>
    </slot>
  </SingleRoot>
</template>

<style src="./UpgradePrompt.css"></style>
