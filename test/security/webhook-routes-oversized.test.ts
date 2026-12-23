import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest'
import { WEBHOOK_BODY_LIMIT } from '../../src/convex/core/webhook-guard'
import { signingSecret } from '../helpers/secrets'
import { mountedRoutes, scaffoldApp, WEBHOOKS } from './webhook-routes'

// S6 on the scaffold's own router, with a webhook secret for each route
// (./webhook-routes.ts lists them): a body over the cap is refused 413
// before a signature is checked, whether its length is declared or only
// read, and one under it reaches the verifier, which refuses it unsigned.

vi.mock('../fixtures/registration/backend/billing.generated', async () => (await import('../helpers/scaffold-world')).scaffoldProducts())
vi.mock('../fixtures/registration/backend/config.generated', async original => (await import('../helpers/scaffold-world')).scaffoldConfig(await original()))
vi.mock('../fixtures/registration/backend/backend', async original => (await import('../helpers/scaffold-world')).scaffoldBackendFile(await original()))

vi.stubEnv('BILLING_ACCESS_TOKEN', 'invariant-token')
vi.stubEnv('EMAIL_API_KEY', 're_invariant')
vi.stubEnv('SITE_URL', 'http://localhost:3000')
vi.stubEnv('AUTH_SECRET', 'invariant-secret-for-the-security-suite-0123456789')
// Billing reads its secret when backend.ts loads, so it is set before anything imports it.
vi.stubEnv('BILLING_WEBHOOK_SECRET', signingSecret())
vi.stubEnv('EMAIL_WEBHOOK_SECRET', signingSecret())

beforeAll(() => {
  // The edge logs each refusal once; the answers are asserted, not the log.
  for (const level of ['log', 'info', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation(() => {})
})

afterAll(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

/** A body of `bytes` bytes, read as text by the edge. */
const bodyOf = (bytes: number) => 'x'.repeat(bytes)

describe.each(WEBHOOKS)('$method $path with its secret', ({ method, path }) => {
  test('answers 413 to a body over the cap, before its signature is checked (S6)', async () => {
    await mountedRoutes()
    const answer = await scaffoldApp().fetch(path, { method, body: bodyOf(WEBHOOK_BODY_LIMIT + 1) })
    expect(answer.status).toBe(413)
  }, 30_000)

  test('answers 413 to a declared length over the cap (S6)', async () => {
    const answer = await scaffoldApp().fetch(path, { method, headers: { 'content-length': String(WEBHOOK_BODY_LIMIT + 1) }, body: bodyOf(16) })
    expect(answer.status).toBe(413)
  })

  test('hands a body under the cap to the verifier, which refuses it unsigned (S6)', async () => {
    const answer = await scaffoldApp().fetch(path, { method, body: JSON.stringify({ type: 'order.paid', data: {} }) })
    expect(answer.status).toBe(403)
  })
})
