import { v } from 'convex/values'

// The shapes the administrators' reads answer, shared by the component that
// counts them and the functions that hand them on.

/** One account as the console lists it. */
const vAdminUser = v.object({
  id: v.string(),
  email: v.string(),
  name: v.string(),
  image: v.union(v.string(), v.null()),
  role: v.string(),
  administrator: v.boolean(),
  banned: v.boolean(),
  banReason: v.union(v.string(), v.null()),
  banExpires: v.union(v.number(), v.null()),
  emailVerified: v.boolean(),
  lastSignInMethod: v.union(v.string(), v.null()),
  passkeyOnly: v.boolean(),
  createdAt: v.number(),
})

/** One page of accounts. */
export const vAdminUserPage = v.object({ page: v.array(vAdminUser), isDone: v.boolean(), continueCursor: v.string() })

/** One account, with its workspaces, its devices and what admitted it. */
export const vAdminUserDetail = v.object({
  user: vAdminUser,
  workspaces: v.array(v.object({ workspaceId: v.string(), name: v.string(), slug: v.string(), role: v.string(), roleName: v.union(v.string(), v.null()), joinedAt: v.number() })),
  sessions: v.array(v.object({ id: v.string(), userAgent: v.union(v.string(), v.null()), createdAt: v.number(), updatedAt: v.number(), expiresAt: v.number(), impersonated: v.boolean() })),
  truncated: v.boolean(),
  ticket: v.union(v.object({ kind: v.string(), label: v.optional(v.string()) }), v.null()),
})

/** One workspace as the console lists it. */
const vAdminWorkspace = v.object({ id: v.string(), name: v.string(), slug: v.string(), logo: v.union(v.string(), v.null()), createdAt: v.number() })

/** One page of workspaces. */
export const vAdminWorkspacePage = v.object({ page: v.array(vAdminWorkspace), isDone: v.boolean(), continueCursor: v.string() })

/** One workspace, with its members and its pending invitations. */
export const vAdminWorkspaceDetail = v.object({
  workspace: vAdminWorkspace,
  members: v.array(v.object({ userId: v.string(), name: v.string(), email: v.string(), role: v.string(), roleName: v.union(v.string(), v.null()), administrator: v.boolean(), banned: v.boolean(), joinedAt: v.number() })),
  invitations: v.array(v.object({ id: v.string(), email: v.string(), role: v.string(), roleName: v.union(v.string(), v.null()), expiresAt: v.number() })),
  truncated: v.boolean(),
})

const vStepCounts = v.object({ signup: v.number(), activation: v.number(), trial: v.number(), paid: v.number() })

/** One value of a dimension, with the people of each step counted under it; a referral code with its owner's name while the owner has an account. */
const vBreakdown = v.array(v.object({ value: v.string(), label: v.optional(v.string()), counts: vStepCounts }))

/** The funnel over a run of weeks, as the Growth view reads it. */
export const vFunnelReport = v.object({
  weeks: v.number(),
  since: v.number(),
  until: v.number(),
  waitlist: v.number(),
  admitted: v.number(),
  signup: v.number(),
  activation: v.number(),
  trial: v.number(),
  paid: v.number(),
  breakdowns: v.object({ invite: vBreakdown, campaign: vBreakdown, referral: vBreakdown, promotion: vBreakdown, answer: vBreakdown }),
  cohorts: v.array(v.object({ week: v.number(), size: v.number(), active: v.array(v.number()) })),
  otherAnswers: v.array(v.string()),
})
