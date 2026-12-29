import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { diagnose, doctorOutcome, runDoctorChecks } from '../../src/diagnostics/engine'
import { guestJobsFinding } from '../../src/diagnostics/checks/protection'
import { devInboxFinding } from '../../src/cli/posture'
import { aiFeatures, mountsComponent, usesProvenance } from '../../src/named-models'

// The doctor findings that read what the backend declares against what the
// deployment and convex.config.ts provide: chats and knowledge stores need
// the Agent and RAG mounts, guest jobs need PROTECTION_PROOF_SECRET, and a
// sandbox demo that publishes the dev inbox needs its opt-in.

const deployed = vi.hoisted(() => ({ names: 'AUTH_SECRET\nSITE_URL\n' }))
vi.mock('#hub/convex-cli', () => ({
  runConvex: vi.fn(async (_rootDir: string, args: string[]) => {
    if (args[0] === 'env' && args[1] === 'default') return { stdout: 'AUTH_SECRET\nSITE_URL\n', stderr: '' }
    if (args[0] === 'env') return { stdout: deployed.names, stderr: '' }
    if (args[0] === 'function-spec') return { stdout: JSON.stringify({ functions: [] }), stderr: '' }
    return { stdout: '{}', stderr: '' }
  }),
}))

let rootDir: string

function app(backend: Record<string, string>) {
  writeFileSync(join(rootDir, '.env.local'), 'CONVEX_DEPLOYMENT=dev:happy-otter-123\n')
  mkdirSync(join(rootDir, 'backend/_generated'), { recursive: true })
  for (const [file, code] of Object.entries(backend)) writeFileSync(join(rootDir, 'backend', file), code)
}

const CHAT = `export const support = ai.chat({ name: 'support', meter: 'ai', model: 'openai/gpt-5-mini' })\n`
const KNOWLEDGE = `export const docs = ai.knowledge({ dimension: 1536, meter: false, model: 'openai/text-embedding-3-small' })\n`
const MOUNTS = `import { defineApp } from 'convex/server'
import agent from '@convex-dev/agent/convex.config'
import rag from '@convex-dev/rag/convex.config.js'
const app = defineApp()
app.use(agent)
app.use(rag)
export default app
`

beforeEach(() => {
  deployed.names = 'AUTH_SECRET\nSITE_URL\n'
  for (const name of ['CONVEX_DEPLOYMENT', 'CONVEX_DEPLOY_KEY', 'NUXT_PUBLIC_BACKEND_URL', 'PROTECTION_PROOF_SECRET']) vi.stubEnv(name, undefined)
  rootDir = mkdtempSync(join(tmpdir(), 'doctor-wave5-'))
  vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 401 })))
})

afterEach(() => {
  rmSync(rootDir, { recursive: true, force: true })
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

async function findingOf(id: string, only: Parameters<typeof runDoctorChecks>[1]['only']) {
  return (await runDoctorChecks(rootDir, { prod: false, only })).find(entry => entry.id === id)
}

describe('ai-components', () => {
  it('warns when a chat or a knowledge store is declared without its component mounted', async () => {
    app({ 'chat.ts': CHAT, 'knowledge.ts': KNOWLEDGE })
    expect(aiFeatures(rootDir)).toMatchObject({ chat: true, knowledge: true })
    const found = await findingOf('ai-components', ['ai'])
    expect(found).toMatchObject({ status: 'warn' })
    expect(found!.message).toContain('ai.chat and ai.knowledge')
    expect(found!.fixHint).toContain('app.use(agent)')
  })

  it('passes once convex.config.ts mounts both, or when nothing needs them', async () => {
    app({ 'chat.ts': CHAT, 'knowledge.ts': KNOWLEDGE, 'convex.config.ts': MOUNTS })
    expect(mountsComponent(rootDir, '@convex-dev/agent')).toBe(true)
    expect(mountsComponent(rootDir, '@convex-dev/rag')).toBe(true)
    expect(await findingOf('ai-components', ['ai'])).toMatchObject({ status: 'pass' })
    rmSync(join(rootDir, 'backend'), { recursive: true, force: true })
    app({ 'backend.ts': 'export const backend = defineBackend({ ...config, billing: {}, ai: {} })\n' })
    expect(await findingOf('ai-components', ['ai'])).toMatchObject({ status: 'pass' })
  })

  it('fails under production posture', async () => {
    app({ 'chat.ts': CHAT })
    const found = (await runDoctorChecks(rootDir, { prod: true, only: ['ai'], deployedNames: ['AUTH_SECRET', 'SITE_URL'] })).find(entry => entry.id === 'ai-components')
    expect(found?.status).toBe('fail')
  })
})

describe('the repair a run suggests', () => {
  it('is limited to the capabilities the run covered, so a check of one never repairs the rest', async () => {
    app({})
    const next = async (prod: boolean, only?: ['auth', 'data']) => doctorOutcome(await diagnose(rootDir, { prod, deployedNames: [], ...(only ? { only } : {}) }), { prod }).next
    expect(await next(true, ['auth', 'data'])).toContain('npx nuxt-backend doctor --fix --only auth,data --prod --yes')
    expect(await next(true)).toContain('npx nuxt-backend doctor --fix --prod --yes')
  })
})

describe('names of the app\'s own', () => {
  it('are no AI option: a column, an object, or another SDK\'s call', () => {
    app({
      'backend.ts': 'export const backend = defineBackend({ ...config, ai: { model: \'openai/gpt-5-mini\' } })\n',
      'schema.ts': 'export default defineSchema({ teams: defineTable({ spendLimit: v.number(), provenance: v.string(), guest: { nested: true } }) })\n',
      'call.ts': 'const seat = { guest: true }\nconst reply = await cohere.chat({ message, seat })\nawait search.knowledge({ query })\n',
    })
    expect(aiFeatures(rootDir)).toEqual({ chat: false, knowledge: false, guestJobs: false, ai: true, spendLimit: false })
    expect(usesProvenance(rootDir)).toBe(false)
  })

  it('and an option given as a variable is set', () => {
    app({ 'backend.ts': 'export const backend = defineBackend({ ...config, ai: { spendLimit, provenance } })\n' })
    expect(aiFeatures(rootDir)).toMatchObject({ ai: true, spendLimit: true })
    expect(usesProvenance(rootDir)).toBe(true)
  })
})

describe('ai-spend-limit', () => {
  /** Production's posture as `doctor --prod` reads it, with only its environment known. */
  const posture = (environment: string) => Promise.resolve({ environment, siteOrigin: 'unset', email: 'unset' } as never)
  const prodFinding = async (environment: string) => (await runDoctorChecks(rootDir, { prod: true, only: ['ai'], deployedNames: ['AUTH_SECRET', 'SITE_URL'], posture: posture(environment) })).find(entry => entry.id === 'ai-spend-limit')

  it('fails a sandbox production whose `ai` key sets no spendLimit, and passes once it does', async () => {
    app({ 'backend.ts': 'export const backend = defineBackend({ ...config, billing: {}, ai: {} })\n' })
    const found = await prodFinding('sandbox')
    expect(found).toMatchObject({ status: 'fail' })
    expect(found!.message).toContain('no_budget')
    expect(found!.fixHint).toContain('spendLimit: { usdPerDay }')
    app({ 'backend.ts': 'export const backend = defineBackend({ ...config, billing: {}, ai: { spendLimit: { usdPerDay: 20 } } })\n' })
    expect(await prodFinding('sandbox')).toMatchObject({ status: 'pass' })
  })

  it('says nothing off a sandbox, without an `ai` key, or in dev', async () => {
    app({ 'backend.ts': 'export const backend = defineBackend({ ...config, billing: {}, ai: {} })\n' })
    expect(await prodFinding('production')).toBeUndefined()
    expect(await findingOf('ai-spend-limit', ['ai'])).toBeUndefined()
    rmSync(join(rootDir, 'backend'), { recursive: true, force: true })
    app({ 'billing.ts': '// defineBackend({ ai: { spendLimit } }) comes later\nexport const billing = setupBilling(components, {})\n' })
    expect(await prodFinding('sandbox')).toBeUndefined()
  })
})

describe('ai-gateway-budget', () => {
  const posture = (environment: string) => Promise.resolve({ environment, siteOrigin: 'unset', email: 'unset' } as never)
  /** The finding on production, its env names those given: the gateway key, or not. */
  const prodFinding = async (environment: string, names: string[] = ['AUTH_SECRET', 'SITE_URL', 'AI_GATEWAY_API_KEY']) =>
    (await runDoctorChecks(rootDir, { prod: true, only: ['ai'], deployedNames: names, posture: posture(environment) })).find(entry => entry.id === 'ai-gateway-budget')
  const DRAFT = 'export const draft = ai.action({ model: \'openai/gpt-5-mini\' })\n'

  it('warns a live production whose `ai` key sets no spendLimit, naming the gateway its calls take and how to cap it', async () => {
    // No Convex AI Gateway provider in this project: the key's Vercel AI Gateway answers.
    app({ 'backend.ts': `export const backend = defineBackend({ ...config, billing: {}, ai: {} })\n${DRAFT}` })
    const found = await prodFinding('production')
    expect(found).toMatchObject({ status: 'warn', capability: 'ai' })
    expect(found!.message).toContain('go through the Vercel AI Gateway')
    expect(found!.message).toContain('Not checked: the Vercel AI Gateway\'s own cap')
    expect(found!.message).not.toContain('Convex AI Gateway')
    expect(found!.fixHint).toContain('spendLimit: { usdPerDay }')
    expect(found!.fixHint).toContain('vercel ai-gateway budgets set api-key')
  })

  it('passes once `ai` key sets a spendLimit, still naming the gateway\'s own cap as not checked', async () => {
    app({ 'backend.ts': `export const backend = defineBackend({ ...config, billing: {}, ai: { spendLimit: { usdPerDay: 20 } } })\n${DRAFT}` })
    const found = await prodFinding('production')
    expect(found).toMatchObject({ status: 'pass' })
    expect(found!.message).toContain('spendLimit pauses AI')
    expect(found!.message).toContain('Not checked')
  })

  it('follows the `ai` key\'s order and routes, and a region pin to the Vercel AI Gateway', async () => {
    // The Convex AI Gateway alone, with no provider package here: no call answers, so no budget to name.
    app({ 'backend.ts': `export const backend = defineBackend({ ...config, billing: {}, ai: { gateway: 'convex' } })\n${DRAFT}` })
    expect(await prodFinding('production')).toBeUndefined()
    // A route sends the named model through the Vercel AI Gateway, whose key production holds.
    app({ 'backend.ts': `export const backend = defineBackend({ ...config, billing: {}, ai: { gateway: 'convex', routes: { 'openai/gpt-5-mini': 'vercel' } } })\n${DRAFT}` })
    expect((await prodFinding('production'))!.message).toContain('go through the Vercel AI Gateway')
    // A region pin goes through the Vercel AI Gateway, whatever answers first otherwise, once production holds its key.
    app({ 'backend.ts': `export const backend = defineBackend({ ...config, billing: {}, ai: { inferenceRegion: 'eu' } })\n${DRAFT}` })
    expect((await prodFinding('production'))!.message).toContain('go through the Vercel AI Gateway')
    // Without it every pinned call is refused, which the key's finding says: no budget to name.
    expect(await prodFinding('production', ['AUTH_SECRET', 'SITE_URL'])).toBeUndefined()
  })

  it('says nothing on a sandbox (ai-spend-limit\'s), without an `ai` key, with no model named, or when no gateway answers', async () => {
    app({ 'backend.ts': `export const backend = defineBackend({ ...config, billing: {}, ai: {} })\n${DRAFT}` })
    expect(await prodFinding('sandbox')).toBeUndefined()
    expect(await prodFinding('production', ['AUTH_SECRET', 'SITE_URL'])).toBeUndefined()
    rmSync(join(rootDir, 'backend'), { recursive: true, force: true })
    app({ 'backend.ts': 'export const backend = defineBackend({ ...config, billing: {}, ai: {} })\n' })
    expect(await prodFinding('production')).toBeUndefined()
    rmSync(join(rootDir, 'backend'), { recursive: true, force: true })
    app({ 'draft.ts': DRAFT })
    expect(await prodFinding('production')).toBeUndefined()
  })
})

describe('protection-guest-jobs', () => {
  const GUESTS = `export const jobs = backend.ai.defineQueue(ai, { guest: { perVisitor: 1 }, kinds: { card: { guest: true } } })\n`

  it('warns while the deployment has no PROTECTION_PROOF_SECRET, and passes once it does', async () => {
    app({ 'jobs.ts': GUESTS })
    expect(await findingOf('protection-guest-jobs', ['protection'])).toMatchObject({ status: 'warn' })
    deployed.names = 'AUTH_SECRET\nSITE_URL\nPROTECTION_PROOF_SECRET\n'
    expect(await findingOf('protection-guest-jobs', ['protection'])).toMatchObject({ status: 'pass' })
  })

  it('never sends production\'s secret through env push, which refuses it', () => {
    app({ 'jobs.ts': GUESTS })
    const [dev] = guestJobsFinding(rootDir, [], { prod: false })
    const [prod] = guestJobsFinding(rootDir, [], { prod: true })
    expect(dev!.fixHint).toContain('env push')
    expect(prod!.fixHint).toContain('npx convex env set --prod PROTECTION_PROOF_SECRET')
    expect(prod!.fixHint).not.toMatch(/env push|\.env\.local/)
  })

  it('says nothing for a queue no visitor may use', async () => {
    app({ 'jobs.ts': 'export const jobs = backend.ai.defineQueue(ai, { kinds: { card: {} } })\n' })
    expect(await findingOf('protection-guest-jobs', ['protection'])).toBeUndefined()
  })
})

describe('deployment-email-dev-inbox under --prod', () => {
  it('warns when a sandbox publishes the dev inbox without its opt-in', () => {
    const posture = { environment: 'sandbox', siteOrigin: 'unset', email: 'unset' } as never
    expect(devInboxFinding({ prod: true, posture, set: false })).toMatchObject({ status: 'warn' })
    expect(devInboxFinding({ prod: true, posture, set: true })).toMatchObject({ status: 'pass' })
  })

  it('accepts the opt-in deploy --sandbox sets on a demo, and still flags it on a live production', () => {
    const on = (environment: string) => devInboxFinding({ prod: true, posture: { environment, siteOrigin: 'unset', email: 'unset' } as never, set: true })
    expect(on('sandbox')).toMatchObject({ status: 'pass' })
    expect(on('production')).toMatchObject({ status: 'warn' })
    expect(on('production').fixHint).toContain('env remove --prod EMAIL_DEV_INBOX')
  })
})

describe('the provider checks with the token on the deployment only', () => {
  it('says they were skipped, and how to run them, when the deployment holds the token and this machine does not', async () => {
    vi.stubEnv('BILLING_ACCESS_TOKEN', undefined)
    app({ 'billing.catalog.ts': 'export default { plans: { pro: { name: \'Pro\', prices: { month: 900 } } } }\n' })
    deployed.names = 'AUTH_SECRET\nSITE_URL\nBILLING_ACCESS_TOKEN\n'
    const found = await findingOf('billing-organization', ['billing'])
    expect(found).toMatchObject({ status: 'warn', message: expect.stringContaining('the checks that read the provider were skipped') })
    // A deployment without one: billing-access says so, and nothing more.
    deployed.names = 'AUTH_SECRET\nSITE_URL\n'
    expect(await findingOf('billing-organization', ['billing'])).toBeUndefined()
  })
})
