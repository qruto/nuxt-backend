/// <reference types="vite/client" />
import { internalMutationGeneric } from 'convex/server'
import { v } from 'convex/values'
import type { Backend } from 'nuxt-backend/server'
import { registrationBackend } from './registration-backend'

// The scaffold an app gets, with every option on that builds functions of
// its own, as the authorization probes and the security invariants read it
// (test/convex-component/authorization-probes.test.ts,
// test/security/functions.test.ts). Both call the same reader, so the list
// the invariants hold is the list the probes call.
//
// A suite that reads it mocks three of the scaffold's files with the
// factories below, the same three in each: a vi.mock is hoisted above the
// imports and belongs to its own test file, so each file declares it and
// loads the factory here.
//
//   vi.mock('../fixtures/registration/backend/billing.generated', async () => (await import('../helpers/scaffold-world')).scaffoldProducts())
//   vi.mock('../fixtures/registration/backend/config.generated', async original => (await import('../helpers/scaffold-world')).scaffoldConfig(await original()))
//   vi.mock('../fixtures/registration/backend/backend', async original => (await import('../helpers/scaffold-world')).scaffoldBackendFile(await original()))

/** The scaffold's directory, as the keys of {@link scaffoldModules} start. */
export const SCAFFOLD = '../fixtures/registration/backend/'

/** The scaffold's modules. The deployment config is no module of functions, and its component imports are for the Convex bundler only. */
export const scaffoldModules = import.meta.glob(['../fixtures/registration/backend/*.ts', '!**/convex.config.ts', '!**/auth.config.ts'])

/** The scaffold's backend, as backend.ts built it. */
const scaffoldBackend = async () => await registrationBackend<Backend>()
const PNG = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='), char => char.charCodeAt(0))

/** The app's own modules beside backend.ts: a metered action, and what the probes' seed writes as the app would. */
export const ownModules = {
  // The app's metered action: spends the workspace's credits.
  [`${SCAFFOLD}ai.ts`]: async () => ({
    transform: (await scaffoldBackend()).ai.meteredAction({ meter: 'credits', args: { prompt: v.string() }, returns: v.object({ echo: v.string() }), handler: async (_ctx, { prompt }) => ({ echo: prompt.toUpperCase() }) }),
  }),
  // A strip, a file, a waitlist entry past its code.
  [`${SCAFFOLD}probe.ts`]: async () => {
    const { storage, access } = await scaffoldBackend()
    return {
      seedStrip: internalMutationGeneric({
        args: { authorId: v.string() },
        handler: async (ctx, { authorId }) => ctx.db.insert('strips' as never, { title: 'Probe', authorId } as never),
      }),
      seedFile: internalMutationGeneric({
        args: { userId: v.string() },
        handler: async (ctx, { userId }) => (await storage.store(ctx as never, PNG.slice().buffer as ArrayBuffer, { userId })).storageId,
      }),
      seedEntry: internalMutationGeneric({
        args: { email: v.string(), join: v.string() },
        handler: async (ctx, input) => (await access.gate.waitlist!(ctx as never, input)).token,
      }),
    }
  },
}

export type Kind = 'query' | 'mutation' | 'action'

/** A registered Convex function, read structurally: its kind and visibility as flags, its validators as JSON. */
export interface ScaffoldFunction {
  isPublic?: boolean
  isQuery?: boolean
  isMutation?: boolean
  isAction?: boolean
  exportArgs: () => string
  exportReturns: () => string
}

/** The app's public functions, `module:export` → kind and the function, read from each module's exports: every packaged one is `backend:<name>`. */
export async function readScaffoldFunctions(): Promise<Map<string, { kind: Kind, fn: ScaffoldFunction }>> {
  const found = new Map<string, { kind: Kind, fn: ScaffoldFunction }>()
  for (const [path, load] of Object.entries({ ...scaffoldModules, ...ownModules })) {
    const module = path.slice(SCAFFOLD.length, -'.ts'.length)
    for (const [name, value] of Object.entries(await load() as Record<string, unknown>)) {
      // A registered function is a function carrying its kind and visibility as flags.
      if (typeof value !== 'function') continue
      const fn = value as unknown as ScaffoldFunction
      if (!fn.isPublic) continue
      const kind = fn.isQuery ? 'query' : fn.isMutation ? 'mutation' : fn.isAction ? 'action' : null
      if (kind) found.set(`${module}:${name}`, { kind, fn })
    }
  }
  return found
}

/** The app's public functions, `module:export` → kind. */
export async function readPublicFunctions(): Promise<Map<string, Kind>> {
  return new Map([...await readScaffoldFunctions()].map(([path, { kind }]) => [path, kind]))
}

/**
 * billing.generated.ts: the scaffold's catalog is empty until `billing sync`
 * fills it, and the server sells nothing outside it. Here it holds the
 * principal's plan, a plan to switch to, and a credit pack to gift.
 */
export function scaffoldProducts() {
  return {
    products: { sandbox: { polar: {
      products: { pro: 'prod_probe', starter: 'prod_probe_starter', credits500: 'prod_probe_pack' },
      plans: { pro: { month: 'prod_probe' }, starter: { month: 'prod_probe_starter' } },
      packs: ['credits500'],
      gifts: { credits500: 'prod_probe_pack_gift' },
      // A discount only the server applies, for the pack the probes buy: a client may not name it.
      discounts: { founder: { id: 'disc_probe_founder', name: 'Founder', percentOff: 30, duration: 'forever', productIds: ['prod_probe_pack'] } },
    } } },
  }
}

/**
 * config.generated.ts: the options an app turns on beside the generated
 * config, each of which builds functions of its own: AI, presence, API keys, outgoing
 * webhooks, a referral program, content reports, the contact form, launch phases
 * with invitations, and people's AI assistants.
 */
export function scaffoldConfig({ config }: { config: object }) {
  return {
    config: {
      ...config,
      ai: {},
      presence: {},
      permissions: { 'strips:read': 'Read comic strips' },
      apiKeys: {},
      agents: {},
      webhooks: { events: { 'strip.finished': 'A strip is ready' } },
      referrals: { rewards: { referrer: { pack: 'credits500' } } },
      access: { phases: ['early-access', 'invite-only', 'public'], memberTickets: {} },
      email: { contact: {} },
      admin: {
        reports: {
          describe: async (ctx: { db: { get: (id: string) => Promise<unknown> } }, { table, id }: { table: string, id: string }) => {
            if (table !== 'strips') return null
            const strip = await ctx.db.get(id) as { title: string, authorId: string } | null
            return strip && { title: strip.title, authorId: strip.authorId }
          },
          hide: async (ctx: { db: { patch: (id: string, value: object) => Promise<void> } }, { id }: { id: string }) => ctx.db.patch(id, { hidden: true }),
        },
      },
    },
  }
}

/** backend.ts: a table whose rows its author shares by a link, as an app declares it beside defineBackend. */
export function scaffoldBackendFile<T extends { backend: Backend }>(app: T): T {
  app.backend.storage.shareable('strips' as never, { path: '/s', canShare: (ctx, strip) => (strip as { authorId: string }).authorId === ctx.user.id })
  return app
}
