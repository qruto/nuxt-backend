import FACTS from './home-facts.json'

/**
 * What the homepage lists, once: the capabilities (a bank of plaques), the
 * services under them (the hero's strip), the files of the backend folder,
 * the provider table and the agent kit. The page renders these and the
 * homepage's Markdown for agents says them (shared/agent-markdown.ts), so
 * the two never drift. Every figure comes from home-facts.json, which
 * `pnpm docs:lookups` writes from the registries. test/docs/homepage.test.ts
 * holds the capabilities to the registry, each status to its docs page and
 * every link to a page that exists.
 */

const WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve']

/** A count as prose writes it: a word up to twelve, digits above. */
export const inWords = (count: number): string => WORDS[count] ?? String(count)

/** The same, to open a sentence or a title. */
export const inWordsCapitalized = (count: number): string => inWords(count).replace(/^\w/, letter => letter.toUpperCase())

/** The line over the hero's title: what the package is, counted. */
export const HOME_TALLY = `One module · ${inWords(FACTS.capabilities)} capabilities · ${inWords(FACTS.providers.length)} billing providers`

/** One capability on the homepage. */
export interface HomeCapability {
  /** Its name, as the registry and `doctor --only` have it. */
  capability: string
  title: string
  /** What an app gets from it, a few nouns long. */
  gives: string
  /** `available` lights green; `experimental` amber, for one whose docs say its API may still change. */
  status: 'available' | 'experimental'
  docs: string
}

export const HOME_CAPABILITIES: readonly HomeCapability[] = [
  { capability: 'auth', title: 'Auth', gives: 'Sign-in codes and passkeys, workspaces, launch phases and invites', status: 'available', docs: '/docs/build/auth' },
  { capability: 'data', title: 'Data', gives: 'Realtime queries, search, checked uploads and share links', status: 'available', docs: '/docs/build/data' },
  { capability: 'jobs', title: 'Jobs', gives: 'Workflows, schedules, queues and retention', status: 'available', docs: '/docs/build/data/jobs' },
  { capability: 'billing', title: 'Billing', gives: 'Plans, credits, promotions, gifts and referrals', status: 'available', docs: '/docs/build/billing' },
  { capability: 'email', title: 'Email', gives: 'Branded templates, topics and one-click unsubscribe', status: 'available', docs: '/docs/build/email' },
  { capability: 'notifications', title: 'Notifications', gives: 'An in-app inbox and web push, each kind opted into', status: 'available', docs: '/docs/build/email/notifications' },
  { capability: 'ai', title: 'AI', gives: 'Metered model calls, generation jobs and chat', status: 'experimental', docs: '/docs/build/ai' },
  { capability: 'protection', title: 'Protection', gives: 'Bot checks, rate limits and content safety', status: 'available', docs: '/docs/build/auth/sign-in/bots' },
  { capability: 'monitoring', title: 'Monitoring', gives: 'Error reports, cron monitors and a health endpoint', status: 'available', docs: '/docs/ship/operate/monitoring' },
  { capability: 'flags', title: 'Flags', gives: 'Rollouts, kill switches and a maintenance banner', status: 'available', docs: '/docs/ship/operate/flags' },
  { capability: 'analytics', title: 'Analytics', gives: 'Revenue metrics and growth funnels in the admin console', status: 'available', docs: '/docs/build/growth/measure/revenue' },
  { capability: 'hosting', title: 'Hosting', gives: 'Vercel first, any host that runs Nuxt, one-command production', status: 'available', docs: '/docs/ship' },
]

/** A service the package runs on: what it gives, in its own words. */
export interface HomeService {
  name: string
  gives: string
}

export const HOME_SERVICES: readonly HomeService[] = [
  { name: 'Convex', gives: 'database, functions, files, scheduler, AI Gateway' },
  { name: 'Better Auth', gives: 'sessions, codes, passkeys, workspaces' },
  { name: 'Polar', gives: 'checkout, subscriptions, meters, portal; or another provider' },
  { name: 'Resend', gives: 'sending, delivery events, topics' },
  { name: 'Vercel', gives: 'hosting, bot checks, firewall' },
  { name: 'Sentry', gives: 'errors, cron monitors, uptime' },
]

/** The backend folder `init` writes, by who writes each file after that. */
export interface HomeFiles {
  owner: string
  files: readonly string[]
  what: string
}

export const HOME_FILES: readonly HomeFiles[] = [
  { owner: 'Yours', files: FACTS.files.own, what: 'The star deploys the package\'s functions; defineBackend configures them.' },
  { owner: 'Managed', files: FACTS.files.managed, what: 'The CLI rewrites them when the package changes them, or when your app starts or stops streaming AI text.' },
  { owner: 'Generated', files: FACTS.files.generated, what: 'Your paths, brand and labels, and the list of functions you deploy.' },
]

/** How many public functions the star export deploys. */
export const HOME_FUNCTIONS = FACTS.functions

/** The billing providers, in the registry's order. */
export const HOME_PROVIDERS: ReadonlyArray<{ id: string, name: string }> = FACTS.providers

/** One row of the provider table: what is compared, and each provider's answer. */
export interface HomeProviderRow {
  name: string
  cells: ReadonlyArray<{ provider: string, text: string, supported: boolean }>
}

/** What a value of the capability registry says to a reader, by row. A value without its words fails the build. */
const PROVIDER_WORDS = {
  pause: { name: 'Pause a subscription', words: { 'until-date': 'Until a date', 'until-resumed': 'Until resumed', 'none': 'No' } },
  refunds: { name: 'Refunds', words: { partial: 'Any amount', full: 'Whole orders', none: 'No' } },
  invoices: { name: 'Invoices', words: { link: 'Hosted page', pdf: 'PDF', none: 'By email only' } },
  meters: { name: 'Meters at the provider', words: { true: 'Yes', false: 'No' } },
  currencies: { name: 'Several currencies', words: { true: 'Yes', false: 'No' } },
} as const satisfies Record<string, { name: string, words: Record<string, string> }>

export const HOME_PROVIDER_ROWS: readonly HomeProviderRow[] = Object.entries(PROVIDER_WORDS).map(([row, { name, words }]) => ({
  name,
  cells: FACTS.providers.map((provider) => {
    const value = String(provider[row as keyof typeof PROVIDER_WORDS])
    const text = (words as Record<string, string>)[value]
    if (!text) throw new Error(`home.ts: no words for \`${row}: ${value}\``)
    return { provider: provider.id, text, supported: value !== 'none' && value !== 'false' }
  }),
}))

/** What `doctor` knows: every finding it can report, and how many fail a production check rather than warn. */
export const HOME_FINDINGS = FACTS.findings

/** The command that writes the agent files into an app: the skills, the `AGENTS.md` section and the MCP server. */
export const AGENT_FILES_COMMAND = 'npx nuxt-backend init --agents'

/** One part of the agent kit. */
export interface HomeAgentTool {
  title: string
  body: string
  link: { to: string, label: string }
}

export const HOME_AGENT_TOOLS: readonly HomeAgentTool[] = [
  {
    title: 'Skills that match your version',
    body: `A core skill with the rules, the CLI and the env, and ${inWords(FACTS.taskSkills)} task skills, one per part of the app. They ship inside the package, so they fit the version you run.`,
    link: { to: '/docs/develop/agents/skills', label: 'Agent skills' },
  },
  {
    title: 'An MCP server for your project',
    body: 'One command, npx nuxt-backend mcp, answers with the doctor\'s findings, each capability\'s state, the upgrade plan, the billing check and the dev inbox. It writes only when a call confirms.',
    link: { to: '/docs/develop/agents/developer-mcp', label: 'Developer MCP server' },
  },
  {
    title: 'Docs an agent can read',
    body: 'Every page has a Markdown twin, llms.txt lists them, and the docs MCP searches them with no sign-in.',
    link: { to: '/docs/develop/agents/docs-for-agents', label: 'Docs for agents' },
  },
]
