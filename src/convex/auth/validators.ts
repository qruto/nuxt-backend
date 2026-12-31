import { type Validator, v } from 'convex/values'

// The shapes the auth functions answer, shared by the component that reads
// the rows and the functions that hand them on.

/** A sign-in from a new device (`SignInAlert`). */
export const vSignInAlert = v.object({
  /** When the device first signed in. */
  at: v.number(),
  browser: v.optional(v.string()),
  os: v.optional(v.string()),
  /** The sign-in was a recovery code's. */
  recovery: v.boolean(),
  /** The session it opened, while the Alerts section may sign it out. */
  sessionId: v.optional(v.string()),
  /** Every session the device opened from then on, that one first. */
  sessionIds: v.optional(v.array(v.string())),
})

/** The roles of a workspace, and what one may hold (`WorkspaceRoles`). */
export const vWorkspaceRoles = v.object({
  roles: v.array(v.object({ id: v.string(), name: v.string(), permissions: v.array(v.string()), members: v.number(), invitations: v.number() })),
  permissions: v.array(v.object({ name: v.string(), label: v.string(), role: v.union(v.literal('member'), v.literal('admin'), v.literal('owner')) })),
  assignable: v.array(v.string()),
  max: v.number(),
})

/** A workspace's invite link, as whoever manages its members reads it (`InviteLink`). */
export const vInviteLink = v.union(
  v.object({ state: v.union(v.literal('off'), v.literal('none')) }),
  v.object({
    state: v.union(v.literal('active'), v.literal('expired'), v.literal('used-up')),
    token: v.string(),
    uses: v.number(),
    maxUses: v.number(),
    expiresAt: v.number(),
    createdBy: v.string(),
  }),
)

/** What a role the workspace made is called and holds; `null` for a built-in one. */
export const vMadeRole = v.union(v.null(), v.object({ name: v.string(), permissions: v.array(v.string()) }))

/** A workspace (`WorkspaceInfo`). */
export const vWorkspaceInfo = v.object({ id: v.string(), name: v.string(), slug: v.string(), logo: v.union(v.null(), v.string()), createdAt: v.number() })

/** The name of a role the workspace made; `null` for a built-in one. */
const vRoleName = v.union(v.null(), v.string())

/** A member of a workspace (`WorkspaceMember`). */
export const vWorkspaceMember = v.object({ id: v.string(), userId: v.string(), role: v.string(), joinedAt: v.number(), name: v.string(), email: v.string(), image: v.union(v.null(), v.string()) })

/** An invitation to a workspace (`WorkspaceInvitation`). */
export const vWorkspaceInvitation = v.object({ id: v.string(), workspaceId: v.string(), email: v.string(), role: v.string(), expiresAt: v.number(), inviterId: v.string() })

/** A person's workspaces, who is in the active one, and the invitations they have not answered (`WorkspacesView`). */
export const vWorkspacesView = v.object({
  workspaces: v.array(v.object({ ...vWorkspaceInfo.fields, role: v.string(), roleName: vRoleName, permissions: v.array(v.string()) })),
  current: v.union(v.null(), v.object({ id: v.string(), members: v.array(vWorkspaceMember), invitations: v.array(vWorkspaceInvitation) })),
  received: v.array(v.object({ ...vWorkspaceInvitation.fields, workspaceName: v.string(), roleName: vRoleName })),
})

/** Where an invite link leads (`InviteLinkPreview`). */
export const vInviteLinkPreview = v.object({
  status: v.union(v.literal('valid'), v.literal('expired'), v.literal('used-up')),
  workspace: v.object({ id: v.string(), name: v.string(), logo: v.union(v.null(), v.string()) }),
  member: v.boolean(),
})

/** A nullable optional field, as Better Auth's adapter writes one. */
const maybe = <T>(validator: Validator<T, 'required', string>) => v.optional(v.union(v.null(), validator))

/**
 * The signed-in account as `getAuthUser` answers it: the `user` row, every
 * field the package's plugins declare, without the hash of a passkey-only
 * account's recovery code. test/unit/auth-user-validator.test.ts holds it to
 * the component's table.
 */
export const vAuthUser = v.object({
  _id: v.string(),
  _creationTime: v.number(),
  name: v.string(),
  email: v.string(),
  emailVerified: v.boolean(),
  image: maybe(v.string()),
  createdAt: v.number(),
  updatedAt: v.number(),
  role: maybe(v.string()),
  banned: maybe(v.boolean()),
  banReason: maybe(v.string()),
  banExpires: maybe(v.number()),
  lastLoginMethod: maybe(v.string()),
  locale: maybe(v.string()),
  passkeyOnly: maybe(v.boolean()),
  twoFactorEnabled: maybe(v.boolean()),
  onboardedAt: maybe(v.number()),
  activationDismissedAt: maybe(v.number()),
  userId: maybe(v.string()),
})
