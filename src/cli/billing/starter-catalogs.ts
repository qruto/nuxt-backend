// The first catalogs `init` and `add billing` offer, one per way an app
// charges. Each is a whole `billing.catalog.ts` that `billing sync` takes as
// it is on every provider. The app's developer edits it from there, so its
// comments say what each line does and how the backend holds people to it.

/** A first catalog: what an app with it sells, in the words the install step asks with, and the text of its `billing.catalog.ts`. */
export interface StarterCatalog {
  /** What the app sells, as an answer to "What will your app sell?". */
  sells: string
  /** What is in it, in one line. */
  hint: string
  /** The file, comments included. */
  text: string
}

/** The lines every first catalog opens with; `uses` names what the file imports or explains beside them. */
const opening = (sells: string): string => `import { defineCatalog } from 'nuxt-backend/billing'

// What the app sells: ${sells}. Every name and price here is
// an example: change them before the first \`npx nuxt-backend billing sync\`, which
// makes them at the billing provider and writes the ids to billing.generated.ts.
// Prices are in cents. https://nuxt-backend.dev/docs/build/billing/catalog
`

/** The quota a plan limits, and what its features do: the same lines in every catalog that has both. */
const limitsAndGates = `  // How many of a thing a plan allows. The function that makes one asks first:
  // \`await backend.billing.requireQuota(ctx, 'projects')\`.
  quotas: { projects: { description: 'projects' } },
  // What a plan unlocks. A function only its subscribers may call says
  // \`feature: 'export'\`, and a page wraps it in \`<Gate feature="export">\`.
`

const subscription: StarterCatalog = {
  sells: 'A subscription',
  hint: 'a free plan with a limit, and Pro by the month or year',
  text: `${opening('a subscription')}export default defineCatalog({
  plans: {
    // Everyone starts here, with no card.
    free: {
      name: 'Free',
      description: 'For trying things out.',
      prices: { month: 0 },
      quotas: { projects: 3 },
    },
    pro: {
      name: 'Pro',
      description: 'For everyday work.',
      prices: { month: 900, year: 9000 },
      trial: { interval: 'day', count: 14 },
      quotas: { projects: 'unlimited' },
      features: ['export'],
    },
  },
${limitsAndGates}  features: { export: { description: 'Export your work' } },
})
`,
}

const aiCredits: StarterCatalog = {
  sells: 'AI features, paid for with credits',
  hint: 'free credits to start, a plan with credits each month, and a pack',
  text: `${opening('AI features, paid for with credits')}export default defineCatalog({
  // What each use of the AI spends: \`backend.ai.meteredAction\` charges it for you.
  // https://nuxt-backend.dev/docs/build/ai/metered-actions
  meters: { credits: {} },
  plans: {
    // Everyone starts here, with no card. \`once\` gives each person the credits
    // one time, so nobody collects them again with a second workspace.
    free: {
      name: 'Free',
      description: 'For a first try.',
      prices: { month: 0 },
      credits: { meter: 'credits', units: 20, once: true },
    },
    pro: {
      name: 'Pro',
      description: 'For making things every week.',
      prices: { month: 1900, year: 19000 },
      credits: { meter: 'credits', units: 1000 },
      // The yearly price gives the credits month by month too, not all at once.
      meterCycle: 'month',
    },
  },
  // Bought once, and kept until they are spent. A credit costs a little more
  // here than on the plan.
  packs: {
    credits500: { name: '500 credits', price: 1500, credits: { meter: 'credits', units: 500 } },
  },
})
`,
}

const lifetime: StarterCatalog = {
  sells: 'Access for life, paid once',
  hint: 'a free plan with a limit, and Pro by the month, by the year or once for good',
  text: `${opening('access for life, paid once')}export default defineCatalog({
  plans: {
    // Everyone starts here, with no card.
    free: {
      name: 'Free',
      description: 'For trying things out.',
      prices: { month: 0 },
      quotas: { projects: 3 },
    },
    // Give this plan no credits: whoever has it for life would get them every
    // month, with no payment behind them.
    pro: {
      name: 'Pro',
      description: 'For everyday work.',
      prices: { month: 900, year: 9000 },
      quotas: { projects: 'unlimited' },
      features: ['export'],
    },
  },
  // Paid once, and Pro is theirs for good. The price is close to three years of
  // Pro, so it doesn't undercut the subscription. To sell a single feature this way,
  // write \`features: ['export']\` in place of \`plan\`.
  // https://nuxt-backend.dev/docs/build/billing/subscriptions/one-time
  packs: {
    lifetime: { name: 'Pro for life', description: 'Pay once and keep it.', price: 24900, plan: 'pro' },
  },
${limitsAndGates}  features: { export: { description: 'Export your work' } },
})
`,
}

const team: StarterCatalog = {
  sells: 'A plan for a whole team',
  hint: 'one price for a workspace, however many people are in it',
  text: `${opening('one plan for a whole team')}//
// A workspace pays one price, and everyone in it is included: a plan is never
// priced per person. What grows with a team is what it makes.
export default defineCatalog({
  plans: {
    // Every workspace starts here, with no card.
    free: {
      name: 'Free',
      description: 'For a first project together.',
      prices: { month: 0 },
      quotas: { projects: 1 },
    },
    team: {
      name: 'Team',
      description: 'One price for everyone in the workspace.',
      prices: { month: 2900, year: 29000 },
      trial: { interval: 'day', count: 14 },
      quotas: { projects: 20 },
      features: ['export'],
    },
    business: {
      name: 'Business',
      description: 'For several teams in one workspace.',
      prices: { month: 9900, year: 99000 },
      quotas: { projects: 'unlimited' },
      features: ['export', 'priority_support'],
    },
  },
${limitsAndGates}  features: {
    export: { description: 'Export your work' },
    priority_support: { description: 'Priority support' },
  },
})
`,
}

const api: StarterCatalog = {
  sells: 'A service with an API, paid for up front',
  hint: 'free credits to start, then packs of credits, and no subscription',
  text: `${opening('a service with an API, paid for up front')}export default defineCatalog({
  // What a call that does work spends: in its endpoint,
  // \`await backend.billing.spendCredits(ctx, { meter: 'credits', value: 1 })\`.
  // A \`GET\` only reads, so it costs nothing. The customer's programs call you
  // with an API key: https://nuxt-backend.dev/docs/build/data/api
  meters: { credits: {} },
  plans: {
    // Everyone starts here, with no card. \`once\` gives each person the credits
    // one time, so nobody collects them again with a second workspace.
    free: {
      name: 'Free',
      description: 'For building and testing.',
      prices: { month: 0 },
      credits: { meter: 'credits', units: 1000, once: true },
    },
  },
  // Paid before they are used, so nobody runs up a bill they can't pay, and kept
  // until they are spent. A bigger pack makes a credit cheaper. Without
  // credits, a call that spends some is refused with the status 402.
  packs: {
    credits10k: { name: '10,000 credits', price: 1000, credits: { meter: 'credits', units: 10_000 } },
    credits50k: { name: '50,000 credits', price: 4500, credits: { meter: 'credits', units: 50_000 } },
    credits250k: { name: '250,000 credits', price: 20000, credits: { meter: 'credits', units: 250_000 } },
  },
})
`,
}

/** The first catalogs, by the name \`--catalog\` takes. */
export const STARTER_CATALOGS = { subscription, 'ai-credits': aiCredits, lifetime, team, api } as const satisfies Record<string, StarterCatalog>

export type StarterCatalogName = keyof typeof STARTER_CATALOGS

export const STARTER_CATALOG_NAMES = Object.keys(STARTER_CATALOGS) as StarterCatalogName[]
