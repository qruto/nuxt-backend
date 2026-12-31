import type { InviteLinkPreview } from '../../../../convex/auth/types'

export type JoinWorkspaceState = 'loading' | 'ready' | 'joined' | 'member' | 'closed' | 'error'

/** What each of `<JoinWorkspace>`'s slots receives. */
export interface JoinWorkspaceSlotContext {
  /** The workspace the link leads to, once read. */
  workspace: InviteLinkPreview['workspace'] | null
  /** Why a `closed` link lets nobody in, or `null`. */
  reason: 'missing' | 'expired' | 'used-up' | null
  /** Where a signed-out person signs in to join; `null` once signed in. */
  signInTo: string | null
  /** Join the workspace. Never rejects: a failure is in `error`. */
  join: () => Promise<void>
  /** Make the workspace the active one and go on into the app. Never rejects: a failure is in `error`. */
  open: () => Promise<void>
  /** Whether an action is on its way. */
  isPending: boolean
  /** Why reading or joining failed, worded; empty otherwise. */
  error: string
}

/** `<JoinWorkspace>`'s slots: one per state, each replacing that state's markup. */
export type JoinWorkspaceSlots = { [State in JoinWorkspaceState]: (context: JoinWorkspaceSlotContext) => unknown }
