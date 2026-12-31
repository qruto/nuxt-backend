import { v } from 'convex/values'
import { components, internal } from './_generated/api'
import { env, internalAction, internalMutation, type MutationCtx } from './_generated/server'
import { backend } from './backend'
import { NOTES_STORE, notes as library } from './library'
import { isLocalDevelopment } from './local'
import { PICTURES } from './sampleModels'
import { PEOPLE, type SamplePerson } from './samplePeople'

// Sample data, so Panels has something in it from the first minute:
//
//   npm run sample
//
// It makes the people of samplePeople.ts, with their workspaces, strips and
// notes, and prints who to sign in as. The code for each prints in the
// terminal that runs `nuxt-backend dev`. Run it again whenever you like: it
// adds what is missing and changes nothing else.
//
// A plan, a pack or a gift costs a payment, so nothing here fakes one: the
// list says what to buy as whom, with the test card.
//
// The functions are internal, and refuse to run anywhere but on your own
// machine (local.ts), as they write accounts outside every sign-in check. An
// app of your own needs none of it: delete this file and samplePeople.ts.

const { events } = backend
const adapter = components.backend.adapter

function requireLocal(): void {
  if (!isLocalDevelopment(env.CONVEX_CLOUD_URL)) throw new Error('Sample data loads on your own machine only. Start Panels with `npx nuxt-backend dev --anonymous`, then run this again.')
}

/** A person's account, and the workspace they open Panels in: the one their strips and credits belong to. */
const vAccount = v.object({ key: v.string(), userId: v.string(), workspaceId: v.string() })
type Account = typeof vAccount.type

const vListed = v.object({ name: v.string(), signInAs: v.string(), see: v.string(), buy: v.optional(v.string()) })

export const load = internalAction({
  args: {},
  returns: v.array(vListed),
  handler: async (ctx): Promise<(typeof vListed.type)[]> => {
    requireLocal()
    const accounts: Account[] = await ctx.runMutation(internal.sample.addPeople, {})
    // A sign-up starts the free plan; these accounts skipped it. One that is on a plan stays as it is.
    for (const entityId of new Set(accounts.map(each => each.workspaceId))) await ctx.runAction(internal.backend.startFreePlan, { entityId })
    await ctx.runMutation(internal.sample.addStrips, { accounts })
    for (const { person, workspaceId } of withPeople(accounts)) {
      for (const note of person.notes ?? []) {
        if (await ctx.runMutation(internal.sample.claimNote, { workspaceId, title: note.title })) await library.addDocument(ctx, { namespace: workspaceId, ...note })
      }
    }
    return PEOPLE.map(({ name, email, see, buy }) => ({ name, signInAs: email, see, ...(buy ? { buy } : {}) }))
  },
})

/** Each account with the person it was made for. */
function withPeople(accounts: Account[]) {
  return accounts.map(account => ({ ...account, person: PEOPLE.find(({ key }) => key === account.key)! }))
}

type Row = { _id: string } & Record<string, unknown>

async function findOne(ctx: MutationCtx, model: string, where: { field: string, value: string }[]): Promise<Row | null> {
  return await ctx.runQuery(adapter.findOne, { model: model as never, where }) as Row | null
}

/** The id of the row `where` finds, made with `data` when there is none. */
async function ensure(ctx: MutationCtx, model: string, where: { field: string, value: string }[], data: Record<string, unknown>): Promise<{ id: string, created: boolean }> {
  const found = await findOne(ctx, model, where)
  if (found) return { id: found._id, created: false }
  const row = await ctx.runMutation(adapter.create, { input: { model: model as never, data: data as never } }) as Row
  return { id: row._id, created: true }
}

/** The workspace of a person who joins nobody: a team by its name, or the personal one a sign-up gets. */
async function ownWorkspace(ctx: MutationCtx, person: SamplePerson, userId: string, now: number): Promise<string> {
  const slug = person.workspace ? `sample-${person.key}` : `personal-${userId.toLowerCase()}`
  const name = person.workspace ?? `${person.name}'s workspace`
  const { id, created } = await ensure(ctx, 'organization', [{ field: 'slug', value: slug }], { name, slug, createdAt: now })
  if (created && person.workspace) await events.recordBackendEvent(ctx, { type: 'workspace.created', actor: { userId }, entityId: id })
  return id
}

export const addPeople = internalMutation({
  args: {},
  returns: v.array(vAccount),
  handler: async (ctx) => {
    requireLocal()
    const now = Date.now()
    const accounts = new Map<string, Account>()
    for (const person of PEOPLE) {
      const { key, name, email, role, passkeyOnly, locale } = person
      const { id: userId } = await ensure(ctx, 'user', [{ field: 'email', value: email }], {
        name, email, emailVerified: true, createdAt: now, updatedAt: now,
        ...(role ? { role } : {}),
        ...(passkeyOnly ? { passkeyOnly } : {}),
        ...(locale ? { locale } : {}),
      })
      const host = person.joins ? accounts.get(person.joins) : undefined
      if (person.joins && !host) throw new Error(`${name} joins ${person.joins}, who must come first in samplePeople.ts.`)
      const workspaceId = host?.workspaceId ?? await ownWorkspace(ctx, person, userId, now)
      const membership = await ensure(ctx, 'member', [{ field: 'organizationId', value: workspaceId }, { field: 'userId', value: userId }], { organizationId: workspaceId, userId, role: host ? 'member' : 'owner', createdAt: now })
      // The trail a real invitation leaves in the workspace's activity.
      if (host && membership.created) {
        await events.recordBackendEvent(ctx, { type: 'workspace.member_invited', actor: { userId: host.userId }, entityId: workspaceId, data: { role: 'member' } })
        await events.recordBackendEvent(ctx, { type: 'workspace.invitation_accepted', actor: { userId }, entityId: workspaceId, data: { role: 'member' } })
      }
      if (person.source) await ctx.runMutation(components.backend.funnel.recordSource, { userId, answer: person.source })
      accounts.set(key, { key, userId, workspaceId })
    }
    return [...accounts.values()]
  },
})

/** A prepared picture as the bytes the package's storage keeps. */
function pictureBytes(index: number): ArrayBuffer {
  return Uint8Array.from(atob(PICTURES[index % PICTURES.length]!), char => char.charCodeAt(0)).buffer
}

// The strips, each in its author's workspace. A ready one keeps its pictures
// as a drawing job does, and its author hears that it is ready. A queued one
// has no job behind it, as one whose job is long gone: its page offers to try
// again. A strip already there, by its idea, stays as it is.
export const addStrips = internalMutation({
  args: { accounts: v.array(vAccount) },
  returns: v.null(),
  handler: async (ctx, { accounts }) => {
    requireLocal()
    for (const { person, userId, workspaceId } of withPeople(accounts)) {
      const kept = await ctx.db.query('strips').withIndex('by_author', q => q.eq('authorId', userId)).take(100)
      for (const { idea, status, captions = [], reportedBy } of person.strips ?? []) {
        if (kept.some(strip => strip.idea === idea)) continue
        const id = await ctx.db.insert('strips', { workspaceId, authorId: userId, authorEmail: person.email, idea, status, panels: [] })
        if (status === 'ready') {
          const panels = []
          for (const [index, caption] of captions.entries()) {
            const imageId = await ctx.runMutation(components.backend.ai.storeImage, { bytes: pictureBytes(index), contentType: 'image/png', owner: workspaceId, userId, models: [], inputs: [id], sourceType: 'trainedAlgorithmicMedia' })
            panels.push({ imageId, caption })
          }
          await ctx.db.patch('strips', id, { panels })
          await events.recordBackendEvent(ctx, { type: 'app.strip_ready', subjectId: userId, entityId: workspaceId, targetId: id })
        }
        const reporterId = accounts.find(({ key }) => key === reportedBy)?.userId
        if (reporterId) await ctx.runMutation(components.backend.reports.fileReport, { subject: { table: 'strips', id }, reporterId, reason: 'abuse' })
      }
    }
    return null
  },
})

// Takes a place in the workspace's `notes` quota, as `library.add` does:
// `false` when a note of that title is there, or no place is left.
export const claimNote = internalMutation({
  args: { workspaceId: v.string(), title: v.string() },
  returns: v.boolean(),
  handler: async (ctx, { workspaceId, title }): Promise<boolean> => {
    requireLocal()
    const { page } = await ctx.runQuery(components.backend.ai.listDocuments, { store: NOTES_STORE, owner: workspaceId, paginationOpts: { numItems: 100, cursor: null } })
    if (page.some(note => note.title === title)) return false
    const { limit, used } = await backend.billing.getQuota(ctx, 'notes', { userId: workspaceId })
    if (limit !== 'unlimited' && used >= limit) return false
    await backend.billing.requireQuota(ctx, 'notes', 1, { userId: workspaceId })
    return true
  },
})
