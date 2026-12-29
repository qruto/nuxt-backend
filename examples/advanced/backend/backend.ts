import { defineBackend } from 'nuxt-backend/server'
import { v } from 'convex/values'
import fr from '../i18n/locales/fr.json'
import { components, internal } from './_generated/api'
import { env, internalAction, internalMutation } from './_generated/server'
import catalog from './billing.catalog'
import { products } from './billing.generated'
import { config } from './config.generated'

// Every function the package ships, deployed under this file's name: a page
// calls `api.backend.<name>`, and a terminal `npx convex run backend:<name>`.
export * from 'nuxt-backend/api'

// The whole backend, in one call. `config` carries the paths, the brand and
// the labels from nuxt.config and app.config: the invitation page at /join
// among them. This app's changes from the starter are marked CUSTOMIZATION.
export const backend = defineBackend({
  ...config,
  // CUSTOMIZATION: the provider webhooks at paths of your own. Point the
  // provider dashboards at them.
  routes: { billing: '/hooks/billing', email: '/hooks/email' },
  hooks: {
    // CUSTOMIZATION: the onboarding workflow below, once an account exists.
    // The packaged welcome email has already gone out.
    'user:created': (ctx, user) => backend.workflows.start(ctx, internal.backend.onSignup, { userId: user.id, email: user.email, name: user.name }),
    // CUSTOMIZATION: app bookkeeping for each paid order, once the billing
    // records hold it: entitlements read fresh in here. A throw runs it again
    // with the same `event.id`.
    'billing:event': async (ctx, event) => {
      if (event.type === 'order.paid') await ctx.runMutation(internal.backend.recordOrder, { orderId: event.order.id })
    },
  },
  // CUSTOMIZATION: restyled templates. The transport stays the packaged one;
  // only the message bodies change, and auth and billing send through them.
  // The app's French messages (i18n/locales/fr.json, the same file the pages
  // read) word the packaged emails for an account whose language is French,
  // and their links open the French pages (/fr/…), as the i18n `strategy` does.
  email: {
    messages: { fr },
    localePaths: 'prefix_except_default',
    templates: {
      otp: ({ email, otp, type }) => ({
        to: email,
        subject: `[Advanced example] Your ${type} code`,
        text: `Your code: ${otp}\n\n(Custom template from backend/backend.ts.)`,
      }),
      invite: ({ email, url, inviterName, inviterEmail, workspaceName, role }) => ({
        to: email,
        subject: `${inviterName || inviterEmail} wants you on ${workspaceName || 'their workspace'}`,
        text: `Join ${workspaceName || 'their workspace'} as ${role}: ${url}\n\n(Custom template from backend/backend.ts.)`,
      }),
      gift: ({ recipientEmail, purchaserName, item, claimUrl }) => ({
        to: recipientEmail,
        subject: `${purchaserName ?? 'Someone'} sent you a gift on Advanced example`,
        text: `${item}. Sign in to receive it: ${claimUrl}\n\n(Custom template from backend/backend.ts.)`,
      }),
    },
  },
  // CUSTOMIZATION: explicit billing config instead of the env-var defaults,
  // and a webhook hook composed after the built-ins. The catalog is
  // billing.catalog.ts, pushed with `npx nuxt-backend billing sync`, which
  // writes its ids to billing.generated.ts as `products`.
  billing: {
    catalog,
    products,
    // Explicit values win over the BILLING_* env defaults (same names here,
    // but any source works: a secrets manager, per-tenant config, …).
    accessToken: env.BILLING_ACCESS_TOKEN,
    webhookSecret: env.BILLING_WEBHOOK_SECRET,
  },
  // The rails for selling metered AI features: every metered action or
  // stream is rate-limited and paid for in prepaid credits with reserve →
  // run → settle, so a failed run consumes nothing. spendLimit is the most a
  // UTC day of model calls may cost the whole app: past it, AI pauses until
  // the day ends. A sandbox deployment, a public demo, refuses AI without one.
  ai: {
    spendLimit: { usdPerDay: 10 },
  },
})

// The builders of your own functions, each named for who may call what it
// builds: a signed-in person, a member of the active workspace, an admin.
export const { user, member, admin } = backend.functions

// App-side bookkeeping written by the `billing:event` hook above, for a paid order.
export const recordOrder = internalMutation({
  args: { orderId: v.string() },
  handler: async (ctx, { orderId }) => {
    await ctx.db.insert('orders', { orderId, at: Date.now() })
    return null
  },
})

// CUSTOMIZATION: a hand-rolled `workflow.define` instead of
// `backend.email.defineSequence`: the step calls the backend component's
// email module directly. Runs once on signup (the `user:created` hook
// above), after the packaged welcome email; steps are durable and retried on
// failure, and the sleep survives restarts and deploys.
//
// After the sleep it reads the account again, as a sequence does: an account
// deleted in the meantime gets nothing, and a changed address gets the email
// at the new one, never at the address it signed up with.
export const onSignup = backend.workflows.define({
  args: { userId: v.string(), email: v.string(), name: v.string() },
  handler: async (step, { userId }) => {
    await step.sleep(3 * 24 * 60 * 60 * 1000, { name: 'three-days' })
    const user = await step.runQuery(components.backend.adapter.findOne, {
      model: 'user',
      where: [{ field: '_id', value: userId }],
      // The run keeps what a step reads.
      select: ['email', 'name'],
    }) as { email: string, name: string } | null
    if (!user) return
    await step.runMutation(components.backend.email.send, {
      to: user.email,
      subject: 'How is it going?',
      text: `Hi${user.name ? ` ${user.name}` : ''}, you signed up three days ago. Reply to this email if anything is in your way.`,
    })
  },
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
