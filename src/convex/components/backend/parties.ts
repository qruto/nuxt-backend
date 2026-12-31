import type { QueryCtx } from './_generated/server.js'
import type { Doc } from './_generated/dataModel.js'
import { MEMBER_COHORT } from '../../access/tickets.js'
import { BACKEND_EVENTS, type BackendEventType, isBackendEventType } from '../../events/catalog.js'

// How the audit trail and the notifications name people: the pseudonym an
// erased account's id becomes, the names a page reads once, and whether an
// administrator is the one who acted.

/** What an erased account's ids become: one pseudonym per erasure, the same in every row it rewrites. */
export const ERASED_PREFIX = 'erased:'

/** What an API key's id carries where an account's would stand (`callerKey`). */
const KEY_PREFIX = 'key:'

/** What the id of someone's AI assistant carries there. */
const AGENT_PREFIX = 'agent:'

/** Who someone named is to the reader. */
export { vPartyKind } from '../../events/validators.js'

/** The names a page reads, each once. */
export function nameReader(ctx: QueryCtx) {
  const users = new Map<string, Promise<string | null>>()
  const workspaces = new Map<string, Promise<string | null>>()
  const cached = (cache: Map<string, Promise<string | null>>, key: string, read: () => Promise<string | null>) => {
    if (!cache.has(key)) cache.set(key, read())
    return cache.get(key)!
  }
  return {
    user: (id: string) => cached(users, id, async () => {
      const userId = ctx.db.normalizeId('user', id)
      return userId ? (await ctx.db.get('user', userId))?.name ?? null : null
    }),
    key: async (id: string) => {
      const keyId = ctx.db.normalizeId('apiKeys', id)
      return keyId ? (await ctx.db.get('apiKeys', keyId))?.name ?? null : null
    },
    agent: async (id: string) => {
      const connectionId = ctx.db.normalizeId('agentConnections', id)
      return connectionId ? (await ctx.db.get('agentConnections', connectionId))?.app.name ?? null : null
    },
    workspace: (id: string) => cached(workspaces, id, async () => {
      const workspaceId = ctx.db.normalizeId('organization', id)
      return workspaceId ? (await ctx.db.get('organization', workspaceId))?.name ?? null : null
    }),
  }
}

/** Someone a row names, as its reader may know them (`id` is null for an administrator and the app, and an erased account's pseudonym). */
export interface NamedParty {
  kind: 'you' | 'user' | 'key' | 'agent' | 'administrator' | 'app' | 'erased'
  id: string | null
  name: string | null
}

/**
 * Who an id is to the reader: `app` for none, `erased` for an account since
 * erased, by the pseudonym its rows share, `you` for the reader, `administrator` (unnamed) when an
 * administrator acted on the reader's account, `key` for one of the
 * workspace's API keys and `agent` for someone's AI assistant, each by its
 * name while there is one, else the other account by its name.
 */
export async function partyOf(names: ReturnType<typeof nameReader>, id: string | undefined, viewerId: string, administrator: boolean): Promise<NamedParty> {
  if (id === undefined) return { kind: 'app', id: null, name: null }
  if (id.startsWith(ERASED_PREFIX)) return { kind: 'erased', id, name: null }
  if (id.startsWith(KEY_PREFIX)) return { kind: 'key', id, name: await names.key(id.slice(KEY_PREFIX.length)) }
  if (id.startsWith(AGENT_PREFIX)) return { kind: 'agent', id, name: await names.agent(id.slice(AGENT_PREFIX.length)) }
  if (id === viewerId) return { kind: 'you', id, name: await names.user(id) }
  if (administrator) return { kind: 'administrator', id: null, name: null }
  return { kind: 'user', id, name: await names.user(id) }
}

/**
 * Whether the actor of a row is an administrator acting on the account the
 * row is about: unnamed in that account's own activity, which says only that
 * an administrator did it. In a package kind of an account's own, only an
 * administrator acts on another account (a role set, a visit, a device
 * signed out from the admin routes), whatever the kind's area, and with
 * `billTo: 'user'` only an administrator refunds an account's order or stops
 * its job; an app's own kinds name whoever acted.
 */
export function administratorActs(row: Pick<Doc<'auditEvents'>, 'type' | 'actorId' | 'subjectId' | 'entityId'>): boolean {
  return isBackendEventType(row.type)
    && (BACKEND_EVENTS[row.type].scope === 'account' || (row.entityId === undefined && ON_AN_ACCOUNTS_BILLING.has(row.type)))
    && row.actorId !== undefined
    && row.actorId !== row.subjectId
}

/** The billing entity's kinds an administrator records on someone else's. */
const ON_AN_ACCOUNTS_BILLING: ReadonlySet<BackendEventType> = new Set(['billing.order_refunded', 'billing.refund_issued', 'job.canceled', 'job.retried'])

/** The kinds only an administrator (or server code) records, whoever the row is about: most are about the app, and name the administrator alone. */
const ADMINISTRATOR_KINDS: ReadonlySet<BackendEventType> = new Set([
  'access.admitted',
  'access.invite_created',
  'access.invite_revoked',
  'access.phase_changed',
  'admin.impersonation_started',
  'admin.password_set',
  'admin.role_changed',
  'admin.user_banned',
  'admin.user_created',
  'admin.user_removed',
  'admin.user_unbanned',
  'admin.user_updated',
  'announcement.cancelled',
  'announcement.ended',
  'announcement.published',
  'announcement.sent',
  'email.suppression_lifted',
  'flag.changed',
  'job.queue_changed',
  'report.appeal_decided',
  'report.crime_flagged',
  'report.decided',
  'waitlist.admitted',
  'waitlist.declined',
  'waitlist.wave_planned',
  'webhook.replayed',
])

/** Whether a row records what an administrator did. A member's own ticket is the one invite a member makes. */
export function administratorsRecord(row: Pick<Doc<'auditEvents'>, 'type' | 'actorId' | 'impersonatorId' | 'subjectId' | 'entityId' | 'data'>): boolean {
  if (row.impersonatorId !== undefined || administratorActs(row)) return true
  if (row.type === 'access.invite_created' && row.data?.label === MEMBER_COHORT) return false
  return isBackendEventType(row.type) && ADMINISTRATOR_KINDS.has(row.type)
}
