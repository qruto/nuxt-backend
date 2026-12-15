import { type ChildProcess, spawn } from 'node:child_process'
import { join } from 'node:path'
import { runConvex } from '../convex-cli'
import { billingProviderName } from '../convex/billing/providers'
import type { BillingProviderName } from '../convex/billing/providers/types'
import { computeDeployment, readEnvFiles } from '../deployment'
import { readTextIfPresent } from '../source-text'
import { canPrompt, type Outcome, withContract } from './contract'
import { CommandFailure, refusal } from './failure'

/** What `open` takes. */
const TARGETS = ['convex', 'vercel', 'billing', 'email'] as const
type OpenTarget = (typeof TARGETS)[number]

/** Each billing provider's dashboard: its sandbox, and production's side. Dodo and Creem have one address, with a switch on the page. */
const BILLING_DASHBOARDS: Readonly<Record<BillingProviderName, { sandbox: string, production: string }>> = {
  polar: { sandbox: 'https://sandbox.polar.sh/dashboard', production: 'https://polar.sh/dashboard' },
  stripe: { sandbox: 'https://dashboard.stripe.com/test/dashboard', production: 'https://dashboard.stripe.com/dashboard' },
  dodo: { sandbox: 'https://app.dodopayments.com', production: 'https://app.dodopayments.com' },
  creem: { sandbox: 'https://www.creem.io/dashboard', production: 'https://www.creem.io/dashboard' },
}

/** The email provider's dashboard: one account for both sides. */
const EMAIL_DASHBOARD = 'https://resend.com/emails'

/** The deployment's dashboard: a cloud one's address from its name, any other's (production, a local backend) from the Convex CLI. */
async function convexDashboard(rootDir: string, prod: boolean): Promise<string> {
  const known = prod ? undefined : computeDeployment(rootDir, { ...readEnvFiles(rootDir), ...process.env }).dashboardUrl
  if (known) return known
  const { stdout, stderr } = await runConvex(rootDir, ['dashboard', '--no-open', ...prod ? ['--prod'] : []])
  const url = /https?:\/\/\S+/.exec(`${stdout}\n${stderr}`)?.[0]
  if (!url) throw new CommandFailure({ code: 'no-dashboard', message: 'the Convex CLI knows no dashboard for this deployment. A self-hosted one has its own address.', kind: 'refused' })
  return url
}

/** The linked Vercel project's dashboard, where Vercel asks which team it is in: `vercel link` keeps the team's id, not its name. */
function vercelDashboard(rootDir: string): string {
  const linked = readTextIfPresent(join(rootDir, '.vercel', 'project.json'))
  if (linked === undefined) throw new CommandFailure({ code: 'vercel-unlinked', message: 'no Vercel project is linked to this folder.', fix: 'npx vercel link', kind: 'person' })
  const { projectName } = JSON.parse(linked) as { projectName?: string }
  return `https://vercel.com/d?to=${encodeURIComponent(`/[team]/${projectName ?? '[project]'}`)}`
}

/** A target's dashboard, on the dev side or production's. */
async function dashboardUrl(rootDir: string, target: OpenTarget, prod: boolean): Promise<string> {
  if (target === 'convex') return convexDashboard(rootDir, prod)
  if (target === 'vercel') return vercelDashboard(rootDir)
  if (target === 'email') return EMAIL_DASHBOARD
  const provider = billingProviderName({ ...readEnvFiles(rootDir), ...process.env }.BILLING_PROVIDER || undefined)
  return BILLING_DASHBOARDS[provider][prod ? 'production' : 'sandbox']
}

/** The system's own opener, with no shell, on the address. */
function opener(url: string): ChildProcess {
  const options = { stdio: 'ignore', detached: true } as const
  if (process.platform === 'darwin') return spawn('open', [url], options)
  if (process.platform === 'win32') return spawn('rundll32', ['url.dll,FileProtocolHandler', url], options)
  return spawn('xdg-open', [url], options)
}

/** Open a URL in the default browser; whether the system took it. */
function openInBrowser(url: string): Promise<boolean> {
  return new Promise((resolve) => {
    const child = opener(url)
    child.on('error', () => resolve(false))
    child.on('spawn', () => {
      child.unref()
      resolve(true)
    })
  })
}

/** What `open` did. */
export interface OpenReport {
  /** The dashboard asked for. */
  target: OpenTarget
  /** Its address. */
  url: string
  /** Whether a browser was asked to show it: never without a terminal, in CI, under a coding agent or with `--json`. */
  opened: boolean
}

export const open = withContract('open', {
  sideEffects: ['reads only'],
  data: '`{ target, url, opened }`: `opened` is false wherever nobody is at a terminal, and under `--json`, where the URL is only printed',
  exitCodes: {
    3: 'no Vercel project is linked, or the Convex CLI asks for a login',
  },
}, {
  meta: { name: 'open', description: 'Open a dashboard in the browser: convex (the default), vercel, billing or email. Where nobody is at a terminal it only prints the URL' },
  args: {
    target: { type: 'positional', description: 'convex, vercel, billing or email', default: 'convex', required: false },
    prod: { type: 'boolean', description: 'Open production\'s side: its deployment, and the billing provider\'s live mode', default: false },
  },
  async run({ args, rootDir, json }): Promise<Outcome<OpenReport>> {
    const target = TARGETS.find(name => name === args.target)
    if (!target) throw refusal(`there is no dashboard named "${args.target}": name one of ${TARGETS.join(', ')}.`, { code: 'usage' })
    const url = await dashboardUrl(rootDir, target, args.prod)
    return { data: { target, url, opened: !json && canPrompt() && await openInBrowser(url) }, lines: [url] }
  },
})
