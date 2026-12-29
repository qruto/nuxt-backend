import { v } from 'convex/values'
import { components, internal } from './_generated/api'
import { env, internalAction, internalMutation, type MutationCtx } from './_generated/server'
import { backend } from './backend'
import { NOTES_STORE, notes as library } from './library'
import { localDeploymentRefusal } from './tryLocal'

const { events: audit } = backend

/**
 * The try kit's personas (`pnpm try`, scripts/try/personas.mjs): accounts in
 * the states a feature of Panels is for, seeded on a local deployment so each
 * can be clicked through by signing in as them. The kit calls these with
 * `convex run`; billing state that costs a payment (a plan, a pack, a gift)
 * is bought at the provider's sandbox checkout, never faked here.
 *
 * The accounts, their workspaces and memberships are written through the
 * auth component's adapter, as fixtures, not through a sign-up: a persona's
 * first sign-in finds its workspace and creates nothing. The personal
 * workspace follows the rule the session hook writes one by
 * (`personal-<userId>`, the owner its only member).
 *
 * Internal, so only an admin key reaches them, and refused anywhere but a
 * local deployment (`localDeploymentRefusal`): they write accounts and
 * strips outside every sign-in check, which only a throwaway local
 * deployment may hold. This file is the site's own (scripts/sync-panels.mjs
 * never writes it): Panels, the template, knows nothing of the kit.
 */

// The deployment's env, typed (`./_generated/server`). The marker is not
// declared in convex.config.ts, which is Panels' own file: the kit sets it
// on its local deployment, and reading a name the app does not declare
// gives its value, or nothing.
function requireLocalDeployment(): void {
  const refusal = localDeploymentRefusal(env)
  if (refusal) throw new Error(refusal)
}

const vPersona = v.object({
  key: v.string(),
  email: v.string(),
  name: v.string(),
  role: v.optional(v.literal('admin')),
  passkeyOnly: v.optional(v.boolean()),
  locale: v.optional(v.string()),
  workspace: v.optional(v.string()),
  joins: v.optional(v.object({ persona: v.string(), role: v.union(v.literal('member'), v.literal('admin')) })),
})

const vSeeded = v.object({
  key: v.string(),
  userId: v.string(),
  // The workspace the persona's sessions open in: the one billing and its strips are for.
  workspaceId: v.string(),
  created: v.boolean(),
})

type Persona = typeof vPersona.type

const adapter = components.backend.adapter

async function findOne(ctx: MutationCtx, model: string, field: string, value: string): Promise<({ _id: string } & Record<string, unknown>) | null> {
  return await ctx.runQuery(adapter.findOne, { model: model as never, where: [{ field, value }] }) as ({ _id: string } & Record<string, unknown>) | null
}

async function create(ctx: MutationCtx, model: string, data: Record<string, unknown>): Promise<string> {
  const row = await ctx.runMutation(adapter.create, { input: { model: model as never, data: data as never } }) as { _id: string }
  return row._id
}

/** The account fields a persona sets beyond its name and address, which an account seeded before them gets on the next seed. */
function accountFields(persona: Persona): Record<string, unknown> {
  return {
    ...(persona.role ? { role: persona.role } : {}),
    // Signs in with a passkey only: a code asked for it is never sent, and the dev inbox never shows its mail.
    ...(persona.passkeyOnly ? { passkeyOnly: true } : {}),
    // The language a sign-up records from the browser; its emails are written in it.
    ...(persona.locale ? { locale: persona.locale } : {}),
  }
}

/** The persona's account, by its email; created when it has none, with the fields the persona sets kept as it says. */
async function ensureUser(ctx: MutationCtx, persona: Persona, now: number): Promise<{ userId: string, created: boolean }> {
  const found = await findOne(ctx, 'user', 'email', persona.email)
  if (found) {
    const update = Object.fromEntries(Object.entries(accountFields(persona)).filter(([field, value]) => found[field] !== value))
    if (Object.keys(update).length > 0) {
      await ctx.runMutation(adapter.updateOne, { input: { model: 'user', where: [{ field: '_id', value: found._id }], update } })
    }
    return { userId: found._id, created: false }
  }
  const userId = await create(ctx, 'user', { name: persona.name, email: persona.email, emailVerified: true, createdAt: now, updatedAt: now, ...accountFields(persona) })
  return { userId, created: true }
}

/** A workspace by its slug, created with the given name when there is none. */
async function ensureWorkspace(ctx: MutationCtx, slug: string, name: string, now: number): Promise<{ workspaceId: string, created: boolean }> {
  const found = await findOne(ctx, 'organization', 'slug', slug)
  return found ? { workspaceId: found._id, created: false } : { workspaceId: await create(ctx, 'organization', { name, slug, createdAt: now }), created: true }
}

/** The membership, created when the user has none in the workspace; its id when it was. */
async function ensureMember(ctx: MutationCtx, organizationId: string, userId: string, role: string, now: number): Promise<string | null> {
  const members = await ctx.runQuery(adapter.findMany, {
    model: 'member',
    where: [{ field: 'organizationId', value: organizationId }, { field: 'userId', value: userId }],
    paginationOpts: { numItems: 1, cursor: null },
  }) as { page: unknown[] }
  return members.page.length === 0 ? await create(ctx, 'member', { organizationId, userId, role, createdAt: now }) : null
}

type Seeded = typeof vSeeded.type

/** The seeded persona whose workspace this one joins. */
function hostOf(persona: Persona, seeded: ReadonlyMap<string, Seeded>): Seeded {
  const host = persona.joins && seeded.get(persona.joins.persona)
  if (!host) throw new Error(`Persona ${persona.key} joins ${persona.joins?.persona}, which is not seeded before it.`)
  return host
}

/** Make an account a member of its host's workspace, with the activity a real invitation leaves on the workspace's trail. */
async function joinHost(ctx: MutationCtx, userId: string, { role }: NonNullable<Persona['joins']>, host: Seeded, now: number): Promise<string> {
  const { workspaceId } = host
  if (await ensureMember(ctx, workspaceId, userId, role, now)) {
    await audit.recordBackendEvent(ctx, { type: 'workspace.member_invited', actor: { userId: host.userId }, entityId: workspaceId, data: { role } })
    await audit.recordBackendEvent(ctx, { type: 'workspace.invitation_accepted', actor: { userId }, entityId: workspaceId, data: { role } })
  }
  return workspaceId
}

/** An account's own workspace: a team one by the persona's key, or the personal one a sign-up gets. */
async function ownWorkspace(ctx: MutationCtx, userId: string, persona: Persona, now: number): Promise<string> {
  const { workspaceId, created } = persona.workspace
    ? await ensureWorkspace(ctx, `try-${persona.key}`, persona.workspace, now)
    : await ensureWorkspace(ctx, `personal-${userId.toLowerCase()}`, `${persona.name}'s workspace`, now)
  await ensureMember(ctx, workspaceId, userId, 'owner', now)
  if (created && persona.workspace) await audit.recordBackendEvent(ctx, { type: 'workspace.created', actor: { userId }, entityId: workspaceId })
  return workspaceId
}

/**
 * Seed the personas' accounts, in order: a persona that joins another's
 * workspace comes after it. Each gets the workspace a sign-up would (a
 * personal one), a team workspace it owns (`workspace`), or a membership in
 * another persona's (`joins`). A team workspace and a membership made here
 * leave the activity the real flows would on the workspace's trail.
 * Idempotent: an account that exists is kept, and only what it lacks is
 * added.
 */
export const seed = internalMutation({
  args: { personas: v.array(vPersona) },
  returns: v.array(vSeeded),
  handler: async (ctx, { personas }) => {
    requireLocalDeployment()
    const now = Date.now()
    const seeded = new Map<string, typeof vSeeded.type>()
    for (const persona of personas) {
      const { userId, created } = await ensureUser(ctx, persona, now)
      const workspaceId = persona.joins
        ? await joinHost(ctx, userId, persona.joins, hostOf(persona, seeded), now)
        : await ownWorkspace(ctx, userId, persona, now)
      seeded.set(persona.key, { key: persona.key, userId, workspaceId, created })
    }
    return [...seeded.values()]
  },
})

const vStrip = v.object({
  authorId: v.string(),
  authorEmail: v.string(),
  workspaceId: v.string(),
  idea: v.string(),
  status: v.union(v.literal('ready'), v.literal('queued')),
  // A ready strip's panels: one per caption, each drawn by the fixture image in its place.
  captions: v.optional(v.array(v.string())),
  // Someone who reported it, as the strip page's report button does.
  reporterId: v.optional(v.string()),
})

/** Base64 to the bytes the component's storage keeps. */
function bytesOf(base64: string): ArrayBuffer {
  const binary = atob(base64)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index)
  return bytes.buffer
}

/**
 * Give the personas their strips, each in the workspace its author's
 * sessions open in. A ready strip gets the fixture panels (base64 PNG images,
 * from the kit's scripts/try/fixtures/), stored in the package's storage as
 * a drawing job stores its images (`ctx.storeImage`): the workspace's files,
 * counted in its quota, with a provenance record naming the strip. Its
 * author then hears it is ready through Panels' own `app.strip_ready` kind
 * (notifications.ts), as `strips.generate` announces one. A queued strip is
 * in line with no job behind it: only a signed-in member puts a metered job
 * in line. A reported strip has an open report in the admin console's
 * Reports tab. Idempotent: a strip whose author has one with that idea in
 * the workspace already is kept. Returns the ideas it created.
 */
export const seedStrips = internalMutation({
  args: { strips: v.array(vStrip), panels: v.array(v.string()) },
  returns: v.array(v.string()),
  handler: async (ctx, { strips, panels }) => {
    requireLocalDeployment()
    const created: string[] = []
    for (const strip of strips) {
      const existing = await ctx.db.query('strips').withIndex('by_workspace', q => q.eq('workspaceId', strip.workspaceId)).take(100)
      if (existing.some(row => row.authorId === strip.authorId && row.idea === strip.idea)) continue
      const id = await ctx.db.insert('strips', { workspaceId: strip.workspaceId, authorId: strip.authorId, authorEmail: strip.authorEmail, idea: strip.idea, status: strip.status, panels: [] })
      if (strip.status === 'ready') {
        const drawn = []
        for (const [index, caption] of (strip.captions ?? []).entries()) {
          const imageId = await ctx.runMutation(components.backend.ai.storeImage, {
            bytes: bytesOf(panels[index % panels.length]!),
            contentType: 'image/png',
            owner: strip.workspaceId,
            userId: strip.authorId,
            models: [],
            inputs: [id],
            sourceType: 'trainedAlgorithmicMedia',
          })
          drawn.push({ imageId, caption })
        }
        await ctx.db.patch('strips', id, { panels: drawn })
        await audit.recordBackendEvent(ctx, { type: 'app.strip_ready', subjectId: strip.authorId, entityId: strip.workspaceId, targetId: id })
      }
      if (strip.reporterId) {
        await ctx.runMutation(components.backend.reports.fileReport, { subject: { table: 'strips', id }, reporterId: strip.reporterId, reason: 'abuse' })
      }
      created.push(strip.idea)
    }
    return created
  },
})

/**
 * Take a place in the workspace's `notes` quota for a note of the kit's, as
 * `library.add` takes one; `false` when a note of that title is there
 * already, or no place is left.
 */
export const claimNote = internalMutation({
  args: { workspaceId: v.string(), title: v.string() },
  returns: v.boolean(),
  handler: async (ctx, { workspaceId, title }): Promise<boolean> => {
    requireLocalDeployment()
    const { page } = await ctx.runQuery(components.backend.ai.listDocuments, { store: NOTES_STORE, owner: workspaceId, paginationOpts: { numItems: 100, cursor: null } })
    if (page.some(note => note.title === title)) return false
    const { limit, used } = await backend.billing.getQuota(ctx, 'notes', { userId: workspaceId })
    if (limit !== 'unlimited' && used >= limit) return false
    await backend.billing.requireQuota(ctx, 'notes', 1, { userId: workspaceId })
    return true
  },
})

/**
 * Put notes in the library of the writers' room, each in the workspace it
 * is for, counted in its quota and embedded as the app's own (`addDocument`):
 * by the prepared model with no AI gateway key (tryModels.ts). Idempotent: a
 * note already there, by its title, is kept. Returns the titles it added.
 */
export const seedNotes = internalAction({
  args: { notes: v.array(v.object({ workspaceId: v.string(), title: v.string(), text: v.string() })) },
  returns: v.array(v.string()),
  handler: async (ctx, { notes }): Promise<string[]> => {
    requireLocalDeployment()
    const added: string[] = []
    for (const { workspaceId, title, text } of notes) {
      if (!await ctx.runMutation(internal.personas.claimNote, { workspaceId, title })) continue
      await library.addDocument(ctx, { namespace: workspaceId, title, text })
      added.push(title)
    }
    return added
  },
})

/**
 * Keep one persona's answer to "How did you hear about us?", as the first
 * run's <HowDidYouHear> step does: the Analytics tab's growth funnel breaks
 * sign-ups down by it, and the question is not asked again. Returns the
 * answer kept (an earlier one stays).
 */
export const seedSource = internalMutation({
  args: { userId: v.string(), answer: v.string() },
  returns: v.union(v.string(), v.null()),
  handler: async (ctx, { userId, answer }) => {
    requireLocalDeployment()
    const source = await ctx.runMutation(components.backend.funnel.recordSource, { userId, answer })
    return source.answer
  },
})
