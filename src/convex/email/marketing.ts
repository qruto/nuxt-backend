import type { Resend } from 'resend'
import { backendError } from '../core/errors.js'
import { normalizeEmail } from '../core/tokens.js'
import { emailProvider } from './provider.js'
import { listAll } from './sync.js'

// The email provider's marketing side, for a campaign in the app's own code:
// `backend.email.segments`, `contacts` and `broadcasts`. The app sees the
// package's own shapes, never the provider's: ids, camelCase fields, times
// in epoch milliseconds.

/** A group of contacts a broadcast goes to. */
export interface EmailSegment {
  id: string
  name: string
  createdAt: number
}

/** One person the provider can send marketing email to. */
export interface EmailContact {
  id: string
  email: string
  firstName: string | null
  lastName: string | null
  /** Whether they unsubscribed from every broadcast. */
  unsubscribed: boolean
  createdAt: number
}

/** One email to a segment, as `broadcasts.list` answers it. */
export interface EmailBroadcast {
  id: string
  /** The name it has in the provider's dashboard. */
  name: string
  segmentId: string | null
  status: 'draft' | 'queued' | 'sent'
  createdAt: number
  /** When it is due, once it was sent with a `scheduledAt`. */
  scheduledAt: number | null
  sentAt: number | null
}

/** The marketing half of `backend.email`. Every call asks the provider, so it runs in an action, and throws `unavailable` (reason `provider_refused`) when the provider refuses. */
export interface EmailMarketing {
  /** Segments: the groups a broadcast is sent to. A contact is one record however many segments it is in. */
  segments: {
    /** Make a segment. */
    create: (input: { name: string }) => Promise<{ id: string }>
    /** Every segment. */
    list: () => Promise<EmailSegment[]>
    /** Delete a segment; its contacts stay. */
    remove: (id: string) => Promise<void>
    /** Put an existing contact in a segment. */
    addContact: (input: { segmentId: string, email: string }) => Promise<void>
    /** Take a contact out of a segment; the contact itself stays. */
    removeContact: (input: { segmentId: string, email: string }) => Promise<void>
  }
  /** Contacts, each found by its address. */
  contacts: {
    /** Add a person, to the segments `segmentIds` names. `properties` holds values `email.contactProperties` declares. */
    create: (input: { email: string, firstName?: string, lastName?: string, unsubscribed?: boolean, properties?: Record<string, string | number>, segmentIds?: string[] }) => Promise<{ id: string }>
    /** One contact with its properties, or `null`. */
    get: (email: string) => Promise<EmailContact & { properties: Record<string, string | number> } | null>
    /** One page of the contacts, of a segment or of all: 100 unless `paginationOpts` says otherwise, which is the most. */
    list: (options?: { segmentId?: string, paginationOpts?: { numItems: number, cursor: string | null } }) => Promise<{ page: EmailContact[], isDone: boolean, continueCursor: string }>
    /** Change the fields given; the rest stay. `null` clears a name or a property. */
    update: (input: { email: string, firstName?: string | null, lastName?: string | null, unsubscribed?: boolean, properties?: Record<string, string | number | null> }) => Promise<void>
    /** Delete a contact, with the segments and topics it was in. One the provider does not have is fine. */
    remove: (email: string) => Promise<void>
  }
  /** Broadcasts: one email to a segment. */
  broadcasts: {
    /**
     * Make a draft. Without `from` it goes from `EMAIL_MARKETING_FROM`, else
     * `EMAIL_FROM`: marketing mail keeps to the subdomain apart from the
     * transactional one when the deployment names it. `topicId` leaves out
     * the people who left that topic.
     */
    create: (input: { segmentId: string, subject: string, html: string, text?: string, topicId?: string, from?: string, replyTo?: string, previewText?: string, name?: string }) => Promise<{ id: string }>
    /** Every broadcast, drafts included. */
    list: () => Promise<EmailBroadcast[]>
    /** Send a draft, now or at `scheduledAt` (epoch milliseconds). */
    send: (id: string, options?: { scheduledAt?: number }) => Promise<void>
    /** Delete a draft, or cancel a scheduled one. */
    remove: (id: string) => Promise<void>
  }
}

/** A call of the provider's API, on the client the deployment's `EMAIL_API_KEY` opens. */
type ProviderCall<T> = (resend: Resend) => Promise<ProviderAnswer<T>>

type ProviderAnswer<T> = { data: T | null, error: { message?: string, name?: string, statusCode?: number | null } | null }

/**
 * The provider's answer, or `unavailable` (reason `provider_refused`): the
 * provider's own words stay in the error's message, for the log, and never
 * reach a client in production.
 */
async function answered<T>(call: ProviderCall<T>): Promise<T> {
  const { data, error } = await call(await emailProvider(process.env.EMAIL_API_KEY))
  if (error) throw backendError('unavailable', { service: 'email', reason: 'provider_refused' }, `[nuxt-backend] Resend: ${error.message}`)
  return data as T
}

/** The provider's answer, or `null` for what it does not have. */
async function found<T>(call: ProviderCall<T>): Promise<T | null> {
  return answered<T | null>(async (resend) => {
    const answer = await call(resend)
    return answer.error && (answer.error.name === 'not_found' || answer.error.statusCode === 404) ? { data: null, error: null } : answer
  })
}

/** Where marketing mail comes from when a broadcast names no sender: the marketing sender, else the transactional one, else the provider's onboarding address. */
function marketingSender(): string {
  return process.env.EMAIL_MARKETING_FROM || process.env.EMAIL_FROM || 'onboarding@resend.dev'
}

const timeOf = (iso: string | null | undefined): number | null => iso ? Date.parse(iso) : null

const contactOf = (row: { id: string, email: string, first_name?: string | null, last_name?: string | null, unsubscribed: boolean, created_at: string }): EmailContact => ({
  id: row.id,
  email: row.email,
  firstName: row.first_name ?? null,
  lastName: row.last_name ?? null,
  unsubscribed: row.unsubscribed,
  createdAt: Date.parse(row.created_at),
})

/** The most contacts one page of the provider holds. */
const CONTACTS_PAGE = 100

/** `backend.email`'s segments, contacts and broadcasts, over the provider the deployment's `EMAIL_API_KEY` opens. */
export function createMarketing(): EmailMarketing {
  return {
    segments: {
      create: async ({ name }) => ({ id: (await answered(resend => resend.segments.create({ name }))).id }),
      list: async () => (await answered(resend => listAll(options => resend.segments.list(options)))).map(row => ({ id: row.id, name: row.name, createdAt: Date.parse(row.created_at) })),
      remove: async (id) => { await answered(resend => resend.segments.remove(id)) },
      addContact: async ({ segmentId, email }) => { await answered(resend => resend.contacts.segments.add({ segmentId, email: normalizeEmail(email) })) },
      removeContact: async ({ segmentId, email }) => { await answered(resend => resend.contacts.segments.remove({ segmentId, email: normalizeEmail(email) })) },
    },
    contacts: {
      create: async ({ email, segmentIds, ...fields }) => {
        const { id } = await answered(resend => resend.contacts.create({ ...fields, email: normalizeEmail(email), ...(segmentIds ? { segments: segmentIds.map(id => ({ id })) } : {}) }))
        return { id }
      },
      get: async (email) => {
        const row = await found(resend => resend.contacts.get({ email: normalizeEmail(email) }))
        return row && { ...contactOf(row), properties: Object.fromEntries(Object.entries(row.properties ?? {}).map(([name, { value }]) => [name, value])) }
      },
      list: async ({ segmentId, paginationOpts } = {}) => {
        const { data, has_more: more } = await answered(resend => resend.contacts.list({
          ...(segmentId ? { segmentId } : {}),
          limit: Math.min(paginationOpts?.numItems ?? CONTACTS_PAGE, CONTACTS_PAGE),
          ...(paginationOpts?.cursor ? { after: paginationOpts.cursor } : {}),
        }))
        return { page: data.map(contactOf), isDone: !more, continueCursor: data.at(-1)?.id ?? paginationOpts?.cursor ?? '' }
      },
      update: async ({ email, ...fields }) => { await answered(resend => resend.contacts.update({ ...fields, email: normalizeEmail(email) })) },
      remove: async (email) => { await found(resend => resend.contacts.remove({ email: normalizeEmail(email) })) },
    },
    broadcasts: {
      create: async ({ from = marketingSender(), ...input }) => ({ id: (await answered(resend => resend.broadcasts.create({ ...input, from }))).id }),
      list: async () => (await answered(resend => listAll(options => resend.broadcasts.list(options)))).map(row => ({
        id: row.id,
        name: row.name,
        segmentId: row.segment_id,
        status: row.status,
        createdAt: Date.parse(row.created_at),
        scheduledAt: timeOf(row.scheduled_at),
        sentAt: timeOf(row.sent_at),
      })),
      send: async (id, { scheduledAt } = {}) => { await answered(resend => resend.broadcasts.send(id, scheduledAt === undefined ? undefined : { scheduledAt: new Date(scheduledAt).toISOString() })) },
      remove: async (id) => { await answered(resend => resend.broadcasts.remove(id)) },
    },
  }
}
