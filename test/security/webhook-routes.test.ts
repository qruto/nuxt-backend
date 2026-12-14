import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest'
import { mountedRoutes, ROUTES, scaffoldApp, WEBHOOKS } from './webhook-routes'

// S6 on the scaffold's own router, without a webhook secret: every route it
// mounts is classified (./webhook-routes.ts), and each webhook answers 503
// before it reads anything, so a deployment that never set its secret
// accepts no delivery. With the secrets, the cap: webhook-routes-oversized.test.ts.

vi.mock('../fixtures/registration/backend/billing.generated', async () => (await import('../helpers/scaffold-world')).scaffoldProducts())
vi.mock('../fixtures/registration/backend/config.generated', async original => (await import('../helpers/scaffold-world')).scaffoldConfig(await original()))
vi.mock('../fixtures/registration/backend/backend', async original => (await import('../helpers/scaffold-world')).scaffoldBackendFile(await original()))

vi.stubEnv('BILLING_ACCESS_TOKEN', 'invariant-token')
vi.stubEnv('EMAIL_API_KEY', 're_invariant')
vi.stubEnv('SITE_URL', 'http://localhost:3000')
vi.stubEnv('AUTH_SECRET', 'invariant-secret-for-the-security-suite-0123456789')
// No secret for either webhook, whatever the shell has.
vi.stubEnv('BILLING_WEBHOOK_SECRET', '')
vi.stubEnv('EMAIL_WEBHOOK_SECRET', '')

beforeAll(() => {
  // The edge warns once per route about the missing secret; the answers are asserted, not the log.
  for (const level of ['log', 'info', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation(() => {})
})

afterAll(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe('the scaffold\'s routes', () => {
  test('are each a webhook or say why not, and none is unaccounted for', async () => {
    expect(await mountedRoutes()).toEqual(Object.keys(ROUTES).sort())
    expect(WEBHOOKS.length).toBeGreaterThan(0)
  }, 30_000)
})

describe.each(WEBHOOKS)('$method $path without its secret', ({ method, path }) => {
  test('answers 503 to a delivery, before reading it (S6)', async () => {
    await mountedRoutes()
    const answer = await scaffoldApp().fetch(path, { method, body: JSON.stringify({ type: 'order.paid', data: {} }) })
    expect(answer.status).toBe(503)
  })
})
