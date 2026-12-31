import { defineBackend } from 'nuxt-backend/server'
import { v } from 'convex/values'
import { internal } from './_generated/api'
import type { Id } from './_generated/dataModel'
import { internalAction } from './_generated/server'
import { activation } from './activation'
import catalog from './billing.catalog'
import { products } from './billing.generated'
import { config } from './config.generated'
import { isMember } from './members'
import { routes } from './routes'

// Every function the package ships, deployed under this file's name: a page
// calls `api.backend.<name>`, and a terminal `npx convex run backend:<name>`.
export * from 'nuxt-backend/api'

const MB = 1024 * 1024

// The whole backend, in one call. `config` carries the paths from
// nuxt.config and the labels from app.config; each key beside it turns a
// domain on or changes one.
export const backend = defineBackend({
  ...config,
  // How many votes one idea takes from everyone together (votes.ts).
  limits: { vote: { kind: 'token bucket', rate: 60, period: 60 * 1000 } },
  // Panels' brand: the package's own emails, sign-in codes and receipts
  // included, use the same layout. The logo is public/email-logo.png.
  brand: { ...config.brand, name: 'Panels', logo: '/email-logo.png', address: 'Panels, 1 Example Street, 10115 Berlin, Germany' },
  // Who may sign up. The first phase holds until an administrator picks
  // another in the console's Access tab, so Panels is open to everyone, and
  // can be closed to invited people or a waitlist with no deploy.
  access: { phases: ['public', 'invite-only', 'early-access'] },
  // What a person or a program may be allowed to do here. Deleting is for the
  // workspace's owner and admins, and for a role they give it to under
  // Settings, Roles, such as "Editor" (strips.ts asks for it). Everyone in
  // the workspace reads strips and draws them, so strips.ts asks for neither:
  // these two are what an API key is given (v1.ts lists what each opens).
  permissions: {
    'strips:delete': 'Delete strips other people started',
    'strips:read': { label: 'Read strips', role: 'member' },
    'strips:draw': { label: 'Draw strips, for credits', role: 'member' },
  },
  hooks: {
    // The onboarding sequence below, once an account exists. The packaged
    // welcome email has already gone out.
    'user:created': (ctx, user) => backend.workflows.start(ctx, internal.backend.onSignup, { userId: user.id, email: user.email, name: user.name }),
    // The strips of a deleted workspace go with it. The package erases what it keeps itself.
    'workspace:deleted': (ctx, { workspace }) => ctx.scheduler.runAfter(0, internal.strips.eraseFor, { workspaceId: workspace.id }),
    // A strip is drawn whole or not at all: a job that failed gave its credits back, so the panels it drew go too.
    'job:ended': async (ctx, { jobId, kind, status, args }) => {
      if (kind !== 'strips:draw' || status === 'done') return
      await ctx.runMutation(internal.strips.dropPanels, { ...(args as { stripId: Id<'strips'> }), jobId })
    },
    // A member who was removed, or left, stops showing up on the workspace's strips (presence.ts).
    'member:removed': (ctx, { workspace, userId }) => ctx.runMutation(internal.presence.leaveWorkspace, { workspaceId: workspace.id, userId }),
  },
  // An erasure deletes the strips the account started, and an export lists
  // them (strips.ts says why not anonymise).
  account: {
    sources: {
      strips: {
        description: 'The strips the account started: each idea, its photo and its drawn panels.',
        export: internal.strips.exportFor,
        forget: internal.strips.forgetFor,
      },
    },
  },
  // Who else has a strip open, live (app/components/StripViewers.vue). A
  // strip's room is `strip:<id>`, and it lets in the members of the strip's
  // workspace only: the same people who may open the strip. Membership is read
  // fresh, because a removed member's sign-in can still name the workspace
  // for a while.
  presence: {
    canJoin: async ({ roomId, userId, claims }, ctx) => {
      const id = roomId.startsWith('strip:') ? ctx.db.normalizeId('strips', roomId.slice('strip:'.length)) : null
      const strip = id ? await ctx.db.get(id) : null
      if (strip === null || strip.hidden || strip.workspaceId !== claims.activeOrganizationId) return false
      return isMember(ctx, strip.workspaceId, userId)
    },
  },
  // The Reports tab: how to describe a reported strip, how to hide one, and
  // how to show it again when an appeal reverses the decision.
  // `files` are what a removed intimate image takes with it: the photo and
  // the panels drawn from it.
  admin: {
    reports: {
      describe: async (ctx, { table, id }) => {
        if (table !== 'strips') return null
        const strip = await ctx.db.get('strips', id)
        return strip && {
          title: strip.idea,
          url: routes.strip(id),
          authorId: strip.authorId,
          files: [strip.photoId, ...strip.panels.map(panel => panel.imageId)].filter(file => file !== undefined),
        }
      },
      hide: async (ctx, { table, id }) => {
        if (table !== 'strips') return
        await ctx.db.patch('strips', id, { hidden: true })
        // Nobody may open a hidden strip, so nobody is still looking at it.
        await backend.presence.removeRoom(ctx, `strip:${id}`)
      },
      // Unset, not `false`: strips.find searches the strips without the field.
      restore: async (ctx, { table, id }) => {
        if (table === 'strips') await ctx.db.patch('strips', id, { hidden: undefined })
      },
    },
  },
  // The first tasks of a new account (activation.ts), and the event that counts as
  // activated in the admin console's funnel.
  events: { checklist: activation, activation: 'app.strip_ready' },
  // Panels' colours and topics, and the languages its emails are written in,
  // by each account's own: the package's translations, as the site runs
  // without @nuxtjs/i18n.
  email: {
    theme: {
      colors: { background: '#f6f1e7', card: '#ffffff', text: '#1d1b16', accent: '#e4572e', accentText: '#ffffff' },
    },
    topics: {
      productNews: {
        name: 'Product news',
        description: 'New styles and features, about once a month.',
        subscribedByDefault: false,
      },
    },
    locales: ['en', 'de', 'es', 'fr', 'ru'],
    // The contact page (app/pages/contact.vue): the admin console's Inbox tab keeps the
    // messages. `to` would also send each to your team's address.
    contact: {},
  },
  // The strip-ready event strips.ts records becomes a notification in the
  // inbox, an email, and a push to each device that allowed them. Its words
  // are labels: app.config.ts sets them. The email shows the first panel.
  notifications: {
    notify: {
      'app.strip_ready': {
        channels: ['app', 'email', 'push'],
        link: event => routes.strip(event.targetId ?? ''),
        email: async ({ event, words, link }, { ctx }) => {
          const cover = await ctx.runQuery(internal.strips.cover, { id: event.targetId as Id<'strips'> })
          return cover && {
            subject: words.title,
            blocks: [
              { image: { src: cover.url, alt: cover.caption, url: link } },
              { heading: cover.idea },
              { button: { label: 'Read it', url: link } },
            ],
          }
        },
      },
    },
  },
  // A flag of the app's own, for the admin console's Flags tab to turn on
  // and roll out: the strips page reads it with `useFlag`.
  flags: {
    ideaExamples: {
      default: false,
      description: 'Three more ideas to start a strip from.',
    },
  },
  // The workspace's own programs, with API keys made on the settings page.
  apiKeys: {},
  // People connect Claude, ChatGPT or another AI assistant to Panels at
  // /mcp, and see and disconnect them at /connected-apps. The assistant's
  // model reads this text.
  agents: {
    instructions: 'Panels turns an idea into a comic strip of three panels. A strip belongs to a workspace, and drawing one costs credits.',
  },
  // What a workspace's other systems can hear about, at an address its owner
  // adds under Settings, Webhooks. strips.ts sends both.
  webhooks: {
    events: {
      'strip.ready': { label: 'A strip is ready', data: v.object({ id: v.string(), idea: v.string() }) },
      'strip.deleted': { label: 'Someone deleted a strip', data: v.object({ id: v.string() }) },
    },
  },
  // Photos only, up to 8 MB, 200 files and 500 MB a workspace, stripped of
  // their EXIF and GPS data.
  storage: {
    maxSize: 8 * MB,
    accept: ['image/jpeg', 'image/png', 'image/webp'],
    quota: { files: 200, bytes: 500 * MB },
    stripMetadata: true,
  },
  // The catalog is billing.catalog.ts, the same on every provider. `npx
  // nuxt-backend billing sync` pushes it to the provider `BILLING_PROVIDER`
  // names and writes its ids to billing.generated.ts as `products`. Where a
  // product sells one currency (Stripe, Dodo, Creem), only the catalog's own
  // prices are sold, and the pricing page offers no other.
  // `lifecycle` turns on what a provider leaves to the app: the EU withdrawal
  // button in the settings, an email before a year renews, the cancel page
  // Germany asks for, and one offer to someone who cancels in the settings, by
  // the reason they give. An offer the provider can't make is never shown.
  billing: {
    catalog,
    products,
    lifecycle: {
      withdrawal: true,
      renewalReminders: true,
      cancelPage: true,
      saveOffers: { too_expensive: { discount: 'stay30' }, unused: { pause: { months: 2 } } },
    },
  },
  // Bring a friend (app/pages/invite-friends.vue): the friend's first payment
  // is cheaper, and once the hold is over (30 days, in case it is refunded)
  // the one who shared gets a pack of credits.
  referrals: {
    rewards: { referred: { discount: 'friend' }, referrer: { pack: 'credits100' } },
    caps: { perReferrer: 20, perMonth: 500 },
  },
  // Moderation refuses a flagged photo (strips.ts); each image a job step
  // stores carries a signed C2PA manifest. A strip costs cents, so 5 dollars
  // a UTC day is room for a busy one, and a `sandbox` deployment refuses AI
  // without a limit.
  ai: {
    moderation: { model: 'meta-llama/llama-guard-4-12b' },
    provenance: { name: 'Panels' },
    spendLimit: { usdPerDay: 5 },
  },
})

// The builders of Panels' own functions: a signed-in person, a member of the
// active workspace, an admin, and a program: a workspace's API key, or a
// person's AI assistant (v1.ts).
export const { user, member, admin, key } = backend.functions

// A finished strip can be shared by a link: a long random token in a URL
// under routes.share (/s). Anyone with it reads the strip, without an
// account, until the author turns the link off or leaves the workspace the
// strip belongs to (strips.shared).
backend.storage.shareable('strips', {
  path: routes.share,
  canShare: async (ctx, strip) => strip.authorId === ctx.user.id && strip.status === 'ready' && !strip.hidden && await isMember(ctx, strip.workspaceId, ctx.user.id),
})

// Runs once on signup: a durable follow-up after the packaged welcome email.
// Steps sleep durably, and each email is delivery-tracked.
export const onSignup = backend.email.defineSequence({
  args: { userId: v.string(), email: v.string(), name: v.string() },
  steps: [
    {
      after: 3 * 24 * 60 * 60 * 1000, // three days later
      email: ({ email, name }) => ({
        to: email,
        subject: 'How is it going?',
        text: `Hi${name ? ` ${name}` : ''}, you signed up three days ago. Reply to this email if anything is in your way.`,
      }),
    },
  ],
})

// A metered action: swap the echo for your model call. Costs 1 credit from
// the 'credits' meter per call (billing.catalog.ts).
export const transform = backend.ai.meteredAction({
  meter: 'credits',
  args: { prompt: v.string() },
  returns: v.object({ echo: v.string(), chargedTo: v.string() }),
  handler: async (ctx, { prompt }) => ({ echo: prompt.toUpperCase(), chargedTo: ctx.usage.entityId }),
})

// Send a transactional email from your own server code, or with `npx convex
// run backend:send`. Internal on purpose: a public action that takes the
// recipient is an open relay on your verified domain.
export const send = internalAction({
  args: { to: v.string(), subject: v.string(), text: v.string() },
  returns: v.union(v.string(), v.null()),
  handler: async (ctx, args) => backend.email.send(ctx, args),
})
