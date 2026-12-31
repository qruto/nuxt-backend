import { inject, provide, type ComputedRef, type InjectionKey, type Ref } from 'vue'
import type { EntitlementBenefit } from '../../../../convex/billing/types/records.js'
import type { UseBillingReturn } from '../../../billing/composables/use-billing'
import type { UseCreditsReturn } from '../../../billing/composables/use-credits'
import type { UseLabelsReturn } from '../../../core/composables/use-labels'
import type { UseWorkspaceReturn, Workspace } from '../../composables/use-workspace'
import type { UsePermissionsReturn } from '../../composables/use-permissions'
import type { UseWorkspaceInviteLinkReturn } from '../../composables/use-workspace-invite-link'
import type { UseWorkspaceRolesReturn } from '../../composables/use-workspace-roles'
import type { SettingsMessage } from '../../utils/settings-message'
import type { CreditPack } from '../../../config'
import type { BillingSection, CancelPlanOptions, PlanState } from '../../../billing/components/workspace-billing'
import type { MembersActions } from './workspace-members'

export type { CancelPlanOptions, PlanState } from '../../../billing/components/workspace-billing'
export type { SettingsMessage } from '../../utils/settings-message'
export type { MembersActions } from './workspace-members'

export type WorkspaceSettingsSection = 'workspaces' | 'members' | 'roles' | 'billing' | 'credits'

export interface WorkspaceSettingsSlotContext extends MembersActions {
  workspace: UseWorkspaceReturn
  /** The active workspace's invite link, read while the members section shows. */
  inviteLink: UseWorkspaceInviteLinkReturn
  /** What the person may do in the active workspace. */
  permissions: UsePermissionsReturn
  /** The roles the active workspace made, read while the members or the roles section shows. */
  roles: UseWorkspaceRolesReturn
  billing: UseBillingReturn
  credits: UseCreditsReturn
  /** The packs to top up with: the credit packs of `appConfig.backend.billing.packs`, else every one on sale. */
  packs: CreditPack[]
  planName: string
  periodEnd: string | null
  cancelAtPeriodEnd: boolean
  /** The state the plan is in (see {@link PlanState}), `null` on the free plan or while it loads. */
  planState: PlanState | null
  /** What the plan and the packs bought include, each benefit in neutral words. */
  benefits: EntitlementBenefit[]
  pricingPath: string
  message: SettingsMessage | null
  pending: string | null
  createWorkspace: (name: string) => Promise<void>
  switchWorkspace: (id: string) => Promise<void>
  /** Cancel at the period's end at once, with the reason and words a flow of your own gathered (both optional). */
  cancelPlan: (options?: CancelPlanOptions) => Promise<void>
  /** Undo the cancellation set for the period's end. */
  keepPlan: () => Promise<void>
  /** Resume a paused plan now. */
  resumePlan: () => Promise<void>
  /** Undo the plan change scheduled for the period's end. */
  cancelChange: () => Promise<void>
  /** Open the billing portal: the payment method, invoices, whole keys and files. */
  openPortal: () => Promise<void>
  /** Keep a gifted plan: an ordinary checkout of it, which moves the pass to the paid plan in place. */
  keepGifted: () => Promise<void>
  /** Switch the plan to another plan's price at once, past the confirmation, settling the period's difference then (`billing.changeOf` says when it applies and how it settles). */
  switchPlan: (price: { plan: string, interval: 'month' | 'year' }) => Promise<void>
  /** Pause the plan from the period's end for 1 to 3 months, resuming by itself after them. */
  pausePlan: (months: number) => Promise<void>
  /** Check a credit pack out, once the consent box is ticked where it shows. */
  buyPack: (key: string) => Promise<void>
  /** The consent box (`<PricingDigitalConsent>`), unticked at first: while it shows, a pack is sold only once it is ticked. */
  digitalConsent: Ref<boolean>
  /** Whether that box shows: there is a pack to buy, and `appConfig.backend.billing.digitalConsent` is on. */
  showsDigitalConsent: boolean
  /** The consent box of a plan (`<PricingDigitalConsent plan>`), unticked at first: while it shows, a gifted plan is kept only once it is ticked. */
  planConsent: Ref<boolean>
  /** Whether that box shows: a gifted plan can be kept by buying it, and `appConfig.backend.billing.planConsent` is on. */
  showsPlanConsent: boolean
  refreshCredits: () => Promise<void>
}

/** `<WorkspaceSettings>`'s slots, one per region; each receives {@link WorkspaceSettingsSlotContext}. */
export interface WorkspaceSettingsSlots {
  /** The whole workspaces section. */
  workspaces: (context: WorkspaceSettingsSlotContext) => unknown
  /** One workspace row, with the workspace and whether it is the active one. */
  workspace: (context: WorkspaceSettingsSlotContext & { entry: Workspace, active: boolean }) => unknown
  /** The create-workspace form. */
  create: (context: WorkspaceSettingsSlotContext) => unknown
  /** The whole members section: who is in the workspace, inviting by email and by link, handing it over and leaving it. */
  members: (context: WorkspaceSettingsSlotContext) => unknown
  /** The whole roles section, for whoever manages the roles: the ones the workspace made, and the form that makes or changes one. */
  roles: (context: WorkspaceSettingsSlotContext) => unknown
  /** The whole plan section: the plan's state and its action, what it includes, and cancelling it. */
  billing: (context: WorkspaceSettingsSlotContext) => unknown
  /** The whole credits section. */
  credits: (context: WorkspaceSettingsSlotContext) => unknown
  /** Below everything. */
  footer: (context: WorkspaceSettingsSlotContext) => unknown
}

/** What `<WorkspaceSettings>` hands its packaged parts beside their props. */
export interface WorkspaceSettingsContext {
  labels: UseLabelsReturn<'settings'>
  context: ComputedRef<WorkspaceSettingsSlotContext>
  /** The component's slots a packaged part renders through when the app fills them. */
  slots: Pick<Partial<WorkspaceSettingsSlots>, 'workspace' | 'create'>
  /** The name the create form holds. */
  newName: Ref<string>
  /** The id of one part of a row, unique to this instance. */
  partId: (key: string, part: string) => string
  /** The plan section's state and actions. */
  section: BillingSection
  /** A pack's name, by its catalog key, for the top-up buttons; `undefined` for one not on sale. */
  packName: (pack: string) => string | undefined
  /** A plan's name, by its catalog key. */
  planName: (plan: string) => string | undefined
}

const WORKSPACE_SETTINGS_CONTEXT: InjectionKey<WorkspaceSettingsContext> = Symbol('nuxt-backend:workspace-settings')

/** @internal */
export function provideWorkspaceSettingsContext(view: WorkspaceSettingsContext): void {
  provide(WORKSPACE_SETTINGS_CONTEXT, view)
}

/** @internal */
export function injectWorkspaceSettingsContext(part: string): WorkspaceSettingsContext {
  const view = inject(WORKSPACE_SETTINGS_CONTEXT, null)
  if (!view) throw new Error(`[nuxt-backend] <${part}> renders inside <WorkspaceSettings>. To build one of your own, use useWorkspaceSettings().`)
  return view
}
