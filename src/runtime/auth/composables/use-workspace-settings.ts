import { computed, ref, toValue, useId, type ComputedRef, type MaybeRefOrGetter, type Ref } from 'vue'
import type { CreditPack } from '../../config'
import { useBackendConfig } from '../../core/composables/use-backend-config'
import { useLabels, type BackendLabels, type LabelKey, type LabelOverrides, type UseLabelsReturn } from '../../core/composables/use-labels'
import { usePagePath } from '../../core/composables/use-page-path'
import { asWritten } from '../../core/utils/as-written'
import { withoutWarning, useApiNamespace } from '../../core/utils/namespace'
import { type BackendError, failureOf } from '../../core/utils/backend-error'
import { formatDate, formatMoney } from '../../core/utils/format'
import type { UseBillingReturn } from '../../billing/composables/use-billing'
import { useBilling } from '../../billing/composables/use-billing'
import { useCredits, type UseCreditsReturn } from '../../billing/composables/use-credits'
import { useFeatures } from '../../billing/composables/use-features'
import { usePricing, type PricingInterval } from '../../billing/composables/use-pricing'
import { createBillingSection, useWorkspaceBilling, type BillingSection, type PlanSwitchOption, type UseWorkspaceBillingReturn } from '../../billing/components/workspace-billing'
import { useDigitalConsent } from '../../billing/utils/digital-consent'
import { isLifetimePack } from '../../billing/utils/lifetime-pack'
import { createMembersSection } from '../components/workspaces/workspace-members'
import type { WorkspaceSettingsSection, WorkspaceSettingsSlotContext } from '../components/workspaces/workspace-settings'
import { type ConfirmFn, type Confirmation, useConfirmation } from '../../core/utils/confirmation'
import { useSettingsMessage, type SettingsMessage } from '../utils/settings-message'
import { workspaceSlug } from '../utils/slug'
import { useWorkspace, type UseWorkspaceReturn, type WorkspaceInfo, type WorkspaceInvitation } from './use-workspace'
import { usePermissions, type UsePermissionsReturn } from './use-permissions'
import { useWorkspaceInviteLink, type UseWorkspaceInviteLinkReturn } from './use-workspace-invite-link'
import { useWorkspaceRoles, type UseWorkspaceRolesReturn } from './use-workspace-roles'

/** Options for {@link useWorkspaceSettings}. */
export interface UseWorkspaceSettingsOptions {
  /** The sections shown, in order. Default: `['workspaces', 'members', 'roles', 'billing', 'credits']`. `roles` shows to whoever manages them. An app without billing shows neither of the last two, and one whose catalog has no credits leaves out `credits`. */
  sections?: MaybeRefOrGetter<WorkspaceSettingsSection[] | undefined>
  /** Pricing page path for the "view plans" link. Default: the resolved default-page path. */
  pricingPath?: MaybeRefOrGetter<string | undefined>
  /** Copy for these settings, over `appConfig.backend.labels.settings` and the translations. */
  labels?: MaybeRefOrGetter<LabelOverrides<BackendLabels['settings']> | undefined>
  /** Confirm what takes something away (a member removed, the workspace handed over or left, a new invite link); return `false` to abort. Default: the question waits in `confirmation`, for a dialog to answer. */
  confirm?: ConfirmFn
  /** The prefix of the ids the sections' parts carry. Default: one of its own (`useId`). */
  id?: string
  onWorkspaceCreated?: (workspace: WorkspaceInfo) => void
  onWorkspaceSwitched?: (id: string) => void
  onMemberInvited?: (invitation: WorkspaceInvitation) => void
  /** The workspace was handed over to this member (the member row's id). */
  onWorkspaceTransferred?: (memberId: string) => void
  onWorkspaceLeft?: (id: string) => void
  onPlanCanceled?: () => void
  onPlanUncanceled?: () => void
  onPlanResumed?: () => void
  onChangeCanceled?: () => void
  /** The plan switched, or was set to switch at the period's end, to this plan at this interval. */
  onPlanChanged?: (plan: string, interval: PricingInterval) => void
  /** The plan was set to pause at the period's end, resuming then (epoch ms; `null` when not known). */
  onPlanPaused?: (resumesAt: number | null) => void
  onToppedUp?: (pack: string) => void
  /** An action failed: what it threw. The message region words it too. */
  onError?: (error: BackendError) => void
}

/** What {@link useWorkspaceSettings} returns. */
export interface UseWorkspaceSettingsReturn {
  workspace: UseWorkspaceReturn
  /** The active workspace's invite link, read while the members section shows. */
  inviteLink: UseWorkspaceInviteLinkReturn
  /** What the person may do in the active workspace. */
  permissions: UsePermissionsReturn
  /** The roles the active workspace made, read while the members or the roles section shows. */
  roles: UseWorkspaceRolesReturn
  billing: UseBillingReturn
  credits: UseCreditsReturn
  /** The plan's state and its rules (`useWorkspaceBilling`). */
  plan: UseWorkspaceBillingReturn
  /** The plan section's groups and actions, as the packaged section offers them. */
  section: BillingSection
  labels: UseLabelsReturn<'settings'>
  /** The sections shown, in order. */
  sections: ComputedRef<WorkspaceSettingsSection[]>
  /** The question an action asks first, without a `confirm` of the app's: show it, and `answer` it. */
  confirmation: Confirmation
  /** The name the create form holds. */
  newName: Ref<string>
  /** The id of one part of a row or a group, unique to these settings. */
  partId: (key: string, part: string) => string
  /** The key of the action in flight, or `null`. */
  pending: Ref<string | null>
  /** What the last action left, in the reader's words: how it went, or why it failed. */
  message: ComputedRef<SettingsMessage | null>
  /** What the status region announces: what an action waits for, then how it went, and that the plan or the credits are loading. */
  statusText: ComputedRef<string>
  /** `true` while the plan or the credits load. */
  isLoading: ComputedRef<boolean>
  /** `true` while an action runs. */
  isPending: ComputedRef<boolean>
  /** A plan's name, by its catalog key, as the pricing names it. */
  planName: (plan: string) => string | undefined
  /** A pack's name, by its catalog key; `undefined` for one not on sale. */
  packName: (pack: string) => string | undefined
  /** Everything the slots receive. */
  context: ComputedRef<WorkspaceSettingsSlotContext>
}

/**
 * `<WorkspaceSettings>` without its markup: the workspaces, the members, the
 * plan and the credits. The workspaces to switch between and create, the
 * members and their invitations come from `useWorkspace`, the invite link
 * from `useWorkspaceInviteLink`, the workspace's own roles from
 * `useWorkspaceRoles`, and the credits to top up from `useCredits`.
 * `useWorkspaceBilling` has the plan in every state its subscription can be
 * in, with what each state calls for. Actions run one at a time. Each
 * outcome shows in one message region, and a failure is never thrown.
 *
 * @example
 * ```vue
 * <script setup lang="ts">
 * import { useWorkspaceSettings } from '#backend/headless'
 *
 * const settings = useWorkspaceSettings({ sections: ['billing'] })
 * </script>
 * <template>
 *   <p>{{ settings.context.value.planName }}</p>
 *   <button v-if="settings.plan.cancellable.value" @click="settings.section.cancelPlan()">Cancel plan</button>
 *   <p v-if="settings.message.value" :role="settings.message.value.ok ? undefined : 'alert'">{{ settings.message.value.text }}</p>
 * </template>
 * ```
 */
export function useWorkspaceSettings(options: UseWorkspaceSettingsOptions = {}): UseWorkspaceSettingsReturn {
  // An app without the `billing` key has no plan and no credits to show, or to wait for.
  const sells = useApiNamespace('billing') !== undefined
  const credits = withoutWarning('billing', () => useCredits())
  const isShown = (section: WorkspaceSettingsSection) => (section !== 'billing' && section !== 'credits') || (sells && (section !== 'credits' || credits.hasMeter.value !== false))
  const sections = computed<WorkspaceSettingsSection[]>(() => (toValue(options.sections) ?? ['workspaces', 'members', 'roles', 'billing', 'credits']).filter(isShown))
  const workspace = useWorkspace()
  const inviteLink = useWorkspaceInviteLink({ enabled: () => sections.value.includes('members') })
  const permissions = usePermissions()
  // The members section names each member's role.
  const roles = useWorkspaceRoles({ enabled: () => sections.value.includes('members') || sections.value.includes('roles') })
  const confirmation = useConfirmation(() => options.confirm)
  const { billing, features, plan, pricing } = withoutWarning('billing', () => ({
    billing: useBilling(),
    features: useFeatures(),
    // The plan's state and its rules. The prices it can switch to are read in the
    // browser only, only when the plan section shows, and in the subscription's own
    // currency: the provider keeps it on a plan change, so a subscriber who pays in
    // dollars is shown dollars wherever they are.
    plan: useWorkspaceBilling({ enabled: () => sections.value.includes('billing') }),
    // The names of the plans and packs, as the catalog has them.
    pricing: usePricing({ enabled: () => sections.value.includes('billing') || sections.value.includes('credits') }),
  }))
  const config = useBackendConfig()
  const labels = useLabels('settings', () => toValue(options.labels))
  const { t, locale } = labels
  const pricingPage = usePagePath('pricing')
  const pricingPath = computed(() => toValue(options.pricingPath) || pricingPage.value || '')
  const { note, message } = useSettingsMessage()
  const pending: Ref<string | null> = ref(null)
  const newName = ref('')
  const uid = options.id ?? useId()
  const partId = (key: string, part: string) => `${uid}-${key}-${part}`
  // What the running action waits for, announced by the status region.
  const progress: Ref<(() => string) | null> = ref(null)

  /**
   * Run one action, one at a time. A second press of a busy button does
   * nothing: the button stays focusable (`aria-disabled`) rather than
   * `disabled`, which would drop focus to the page. Nor does any other press
   * while an action runs: `pending` holds one key, so a second action would
   * take its place, and the first one's end would clear the second's, letting
   * a cancellation on its way be closed and sent again. Resolves `true` once
   * the action went through.
   */
  async function run(key: string, busy: () => string, action: () => Promise<unknown>, okText?: () => string): Promise<boolean> {
    if (pending.value !== null) return false
    note.value = null
    pending.value = key
    progress.value = busy
    try {
      await action()
      if (okText) note.value = { ok: true, text: okText }
      return true
    }
    catch (e) {
      note.value = { ok: false, text: () => labels.errorMessage(e) }
      options.onError?.(failureOf(e))
      return false
    }
    finally {
      pending.value = null
      progress.value = null
    }
  }

  const createWorkspace = async (name: string) => {
    const trimmed = name.trim()
    if (!trimmed) return
    await run('create', () => t('creating'), async () => {
      const created = await workspace.create({ name: trimmed, slug: workspaceSlug(trimmed) })
      newName.value = ''
      options.onWorkspaceCreated?.(created)
    }, () => t('created', { name: trimmed }))
  }
  const switchWorkspace = async (id: string) => void await run(`switch:${id}`, () => t('switching'), async () => {
    await workspace.setActive(id)
    options.onWorkspaceSwitched?.(id)
  })
  const planName = (key: string) => pricing.plans.value?.find(entry => entry.key === key)?.name
  const packOffer = (key: string) => pricing.packs.value?.find(entry => entry.key === key)
  const packName = (key: string) => packOffer(key)?.name
  const consent = useDigitalConsent(() => packs.value.length > 0 && billing.canManage.value)
  // A gifted plan's holder buys the plan to keep it: the one purchase of a plan here.
  const planConsent = useDigitalConsent(() => plan.actions.value.includes('keep-gifted') && billing.canManage.value, 'plan')
  const buyPack = async (key: string) => void await run(`pack:${key}`, () => t('toppingUp'), async () => {
    if (!packName(key)) return
    await credits.topUp(key, { redirect: true, ...consent.option(packOffer(key)) })
    options.onToppedUp?.(key)
  })
  const refreshCredits = async () => void await run('refresh', () => t('refreshing'), () => credits.refresh())

  const members = createMembersSection({
    workspace,
    inviteLink,
    permissions,
    roles,
    labels,
    confirmation,
    pending,
    run,
    onMemberInvited: invitation => options.onMemberInvited?.(invitation),
    onWorkspaceTransferred: memberId => options.onWorkspaceTransferred?.(memberId),
    onWorkspaceLeft: id => options.onWorkspaceLeft?.(id),
  })

  // The app's credit packs, in its order; without any, every one on sale, as `<PricingTable>` shows them. One sold for good tops nothing up: the pricing page sells it.
  const packs = computed<CreditPack[]>(() => (config.billing.packs.length > 0
    ? asWritten<CreditPack[]>(config.billing.packs)
    : (pricing.packs.value ?? []).map(pack => ({ key: pack.key }))).filter(({ key }) => {
    const offer = packOffer(key)
    return !offer || !isLifetimePack(offer)
  }))

  /** Every price on sale the plan can switch to (`plan.change.targets`), in the section's words: each named with its period, priced in the subscription's currency. */
  function switchOptions(): PlanSwitchOption[] {
    return (plan.change.targets.value ?? []).map(target => ({
      plan: target.plan,
      interval: target.interval,
      name: t(`billedAt.${target.interval}` as LabelKey<BackendLabels['settings']>, { plan: planName(target.plan) ?? target.name }),
      price: `${formatMoney(target.amount, target.currency, locale.value)}${t(`period.${target.interval}` as LabelKey<BackendLabels['settings']>)}`,
    }))
  }

  const events = {
    'plan-canceled': () => options.onPlanCanceled?.(),
    'plan-uncanceled': () => options.onPlanUncanceled?.(),
    'plan-resumed': () => options.onPlanResumed?.(),
    'change-canceled': () => options.onChangeCanceled?.(),
    'plan-changed': (key: unknown, interval: unknown) => options.onPlanChanged?.(key as string, interval as PricingInterval),
    'plan-paused': (resumesAt: unknown) => options.onPlanPaused?.(resumesAt as number | null),
  }
  const section = createBillingSection({
    billing,
    plan,
    features,
    labels,
    pending,
    run: async (...action) => void await run(...action),
    partId,
    planName,
    switchOptions,
    agreed: planConsent.option,
    notify: (event, ...args) => (events[event] as (...values: unknown[]) => void)(...args),
    announce: (text) => {
      note.value = { ok: true, text }
    },
  })

  const currentPlanName = computed(() => {
    const held = billing.subscription.value
    // Not known yet, or not readable: never claim the free plan.
    if (held === undefined) return '—'
    // A gifted plan is named by its plan.
    const key = billing.pass.value?.plan ?? held?.plan
    if (!key || held?.free) return t('free')
    return planName(key) ?? t('unknownPlan')
  })
  const periodEnd = computed(() => {
    const end = billing.subscription.value?.currentPeriodEnd
    return end == null ? null : formatDate(end, undefined, locale.value)
  })

  const context = computed<WorkspaceSettingsSlotContext>(() => ({
    ...members.value,
    workspace,
    inviteLink,
    permissions,
    roles,
    billing,
    credits,
    packs: packs.value,
    planName: currentPlanName.value,
    periodEnd: periodEnd.value,
    cancelAtPeriodEnd: billing.subscription.value?.cancelAtPeriodEnd === true,
    planState: section.state.value,
    benefits: section.benefits.value,
    pricingPath: pricingPath.value,
    message: message.value,
    pending: pending.value,
    createWorkspace,
    switchWorkspace,
    cancelPlan: section.cancelPlan,
    keepPlan: section.keepPlan,
    resumePlan: section.resumePlan,
    cancelChange: section.cancelChange,
    openPortal: section.openPortal,
    keepGifted: section.keepGifted,
    switchPlan: section.switchPlan,
    pausePlan: section.pausePlan,
    buyPack,
    digitalConsent: consent.agreed,
    showsDigitalConsent: consent.shows.value,
    planConsent: planConsent.agreed,
    showsPlanConsent: planConsent.shows.value,
    refreshCredits,
  }))

  const isLoading = computed(() => sells && ((billing.subscription.value === undefined && !billing.error.value) || credits.isLoading.value))
  return {
    workspace,
    inviteLink,
    permissions,
    roles,
    billing,
    credits,
    plan,
    section,
    labels,
    sections,
    confirmation,
    newName,
    partId,
    pending,
    message,
    statusText: computed(() => {
      if (progress.value) return progress.value()
      if (billing.isFinishingCheckout.value) return t('finishingPurchase')
      if (message.value?.ok) return message.value.text
      if (billing.hasFailedCheckout.value) return t('paymentFailed')
      return isLoading.value ? t('loading') : ''
    }),
    isLoading,
    isPending: computed(() => pending.value !== null),
    planName,
    packName,
    context,
  }
}
