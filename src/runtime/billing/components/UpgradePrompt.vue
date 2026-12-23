<script setup lang="ts">
import { computed } from 'vue'
import type { BackendLabels, LabelOverrides } from '../../core/composables/use-labels'
import { useUpgradePrompt } from '../composables/use-upgrade-prompt'
import { planNames } from '../utils/upgrade-offer'
import { SingleRoot } from '../../core/utils/vnodes'
import type { UpgradePromptSlotContext, UpgradePromptSlots } from './upgrade-prompt'

/**
 * What someone whose plan lacks a feature sees: a sentence naming the plans
 * on sale that include it, in pricing order, and a link to the first of
 * them on the pricing page (`/pricing?plan=<key>`). The plans come from the
 * catalog (`usePricing`, by each plan's `featureKeys`), so the prompt offers
 * exactly the plans the server's `requireFeature` names; a
 * `feature_required` refusal's own `plans` can be handed over as they are.
 * A workspace member who manages none of its billing gets no link, and is
 * asked to ask an owner or admin instead.
 * The logic is `useUpgradePrompt`, so markup of your own can do the same.
 *
 * The `fallback` of `<Gate feature>`: the gate decides whether the feature
 * is there, the prompt says how to get it. `data-upgrade` attributes for
 * styling, slots for every region, and its copy from the `upgrade` labels.
 *
 * With `cooldown` (ms) it offers "Not now", and once dismissed stays hidden
 * that long, per feature for the signed-in person, kept in this browser.
 * Only the prompt waits: the gate stays locked, and the server still
 * refuses with `feature_required`. A prompt without `cooldown`, such as one
 * shown for a refusal of a click the person made, always shows.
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
  /** Copy for this prompt, over `appConfig.backend.labels.upgrade` and the translations. */
  labels?: LabelOverrides<BackendLabels['upgrade']>
  /**
   * How long the prompt stays hidden after "Not now", in milliseconds: it
   * offers the dismiss only with one. Counted per feature (or per the
   * `plans` named) for the signed-in person.
   */
  cooldown?: number
}>(), { feature: undefined, plans: undefined, labels: undefined, cooldown: undefined })
const emit = defineEmits({
  /** "Not now": the prompt hides for `cooldown`. */
  dismissed: () => true,
})
defineSlots<UpgradePromptSlots>()

const offer = useUpgradePrompt({
  feature: () => props.feature,
  plans: () => props.plans,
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
              {{ ' ' }}{{ t('availableOn', { plans: planNames(context.plans, locale) }) }}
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
            >{{ context.plan ? t('upgrade', { plan: context.plan.name }) : t('seePlans') }}</a>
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
