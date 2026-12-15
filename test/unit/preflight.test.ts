import { describe, expect, it } from 'vitest'
import { backendEnv } from 'nuxt-backend/app'
import { collectPreflightFindings, formatPreflightSummary, needsSetup, OPTIONAL_DEPLOYMENT_ENV, REQUIRED_DEPLOYMENT_ENV, type PreflightFinding } from '../../src/diagnostics/preflight'

function byId(findings: PreflightFinding[], id: string): PreflightFinding {
  const finding = findings.find(f => f.id === id)
  if (!finding) throw new Error(`missing finding: ${id}`)
  return finding
}

const fullEnv = {
  AUTH_SECRET: 'a'.repeat(44),
  SITE_URL: 'https://app.example.com',
  EMAIL_API_KEY: 're_123',
  EMAIL_FROM: 'hello@example.com',
  EMAIL_WEBHOOK_SECRET: 'whsec_email',
  BILLING_ACCESS_TOKEN: 'oat_123',
  BILLING_WEBHOOK_SECRET: 'whsec_billing',
  BACKEND_ENVIRONMENT: 'sandbox',
}

describe('deployment env contract', () => {
  it('names every backendEnv var exactly once across the required and optional tiers', () => {
    // `env push`, `doctor`, and the DevTools env tab iterate these two lists —
    // a var declared in `backendEnv` but missing here is silently never
    // pushed or reported.
    const tiers = [...REQUIRED_DEPLOYMENT_ENV, ...Object.keys(OPTIONAL_DEPLOYMENT_ENV)].sort()
    expect(tiers).toEqual(Object.keys(backendEnv).sort())
    expect(new Set(tiers).size).toBe(tiers.length)
  })

  it('keeps the kind of deployment optional: unset keeps every provider in its test mode', () => {
    expect(OPTIONAL_DEPLOYMENT_ENV).toHaveProperty('BACKEND_ENVIRONMENT')
    expect(REQUIRED_DEPLOYMENT_ENV).not.toContain('BACKEND_ENVIRONMENT')
  })
})

describe('collectPreflightFindings', () => {
  it('passes on a fully configured environment', () => {
    const findings = collectPreflightFindings({ env: fullEnv, siteUrlConfigured: true })
    expect(findings.every(finding => finding.status === 'pass')).toBe(true)
  })

  it('warns when no backend site URL is configured', () => {
    const findings = collectPreflightFindings({ env: {}, siteUrlConfigured: false })
    const finding = byId(findings, 'backend-site-url')
    expect(finding.status).toBe('warn')
    expect(finding.fixHint).toContain('NUXT_PUBLIC_BACKEND_URL')
  })

  it('names 0.6\'s NUXT_PUBLIC_CONVEX_SITE_URL, which nothing reads, and the name to set, though a site URL derives', () => {
    const env = { ...fullEnv, NUXT_PUBLIC_CONVEX_SITE_URL: 'https://api.example.com' }
    const finding = byId(collectPreflightFindings({ env, siteUrlConfigured: true }), 'backend-site-url')
    expect(finding.status).toBe('warn')
    expect(finding.message).toContain('https://api.example.com')
    expect(finding.fixHint).toContain('Rename NUXT_PUBLIC_CONVEX_SITE_URL to NUXT_PUBLIC_BACKEND_SITE_URL')
    // Once the new name is set too, the old one is a leftover nothing reads.
    expect(byId(collectPreflightFindings({ env: { ...env, NUXT_PUBLIC_BACKEND_SITE_URL: 'https://api.example.com' }, siteUrlConfigured: true }), 'backend-site-url').status).toBe('pass')
  })

  it.each([
    ['short', 'too-short'],
    ['placeholder', 'changeme'],
    ['placeholder (case-insensitive)', 'SECRET'],
  ])('fails on a weak auth secret (%s)', (_label, secret) => {
    const findings = collectPreflightFindings({ env: { AUTH_SECRET: secret }, siteUrlConfigured: true })
    expect(byId(findings, 'auth-secret').status).toBe('fail')
  })

  it('only warns when the auth secret is not visible locally', () => {
    const findings = collectPreflightFindings({ env: {}, siteUrlConfigured: true })
    const finding = byId(findings, 'auth-secret')
    expect(finding.status).toBe('warn')
    expect(finding.message).toContain('required')
  })

  it.each(['not a url', 'ftp://example.com', 'app.example.com'])(
    'fails on an invalid SITE_URL (%s), without repeating the value',
    (siteUrl) => {
      const findings = collectPreflightFindings({ env: { SITE_URL: siteUrl }, siteUrlConfigured: true })
      expect(byId(findings, 'site-url').status).toBe('fail')
      expect(byId(findings, 'site-url').message).not.toContain(siteUrl)
    },
  )

  it('hints a fresh AUTH_SECRET piped in, never one on the command line', () => {
    for (const env of [{}, { AUTH_SECRET: 'changeme' }]) {
      const { fixHint } = byId(collectPreflightFindings({ env, siteUrlConfigured: true }), 'auth-secret')
      expect(fixHint).toContain('openssl rand -base64 32 | npx convex env set AUTH_SECRET')
      expect(fixHint).not.toContain('$(')
    }
  })

  it('reports missing optional email/billing env as warns describing the degradation', () => {
    const findings = collectPreflightFindings({ env: {}, siteUrlConfigured: true })
    for (const id of ['email-transport', 'email-webhook-secret', 'billing-access', 'billing-webhook-secret']) {
      expect(byId(findings, id).status).toBe('warn')
      expect(byId(findings, id).message).toContain('optional')
      // Optional tier never claims a deploy will fail.
      expect(byId(findings, id).message).not.toContain('deploy fails')
    }
    expect(byId(findings, 'email-transport').message).toContain('sign-in codes print in the dev console')
    expect(byId(findings, 'billing-access').message).toContain('checkout')
  })

  it('passes each optional capability independently once its gate var is set', () => {
    const findings = collectPreflightFindings({
      env: { EMAIL_API_KEY: 're_123' },
      siteUrlConfigured: true,
    })
    expect(byId(findings, 'email-transport').status).toBe('pass')
    expect(byId(findings, 'email-webhook-secret').status).toBe('warn')
    expect(byId(findings, 'billing-access').status).toBe('warn')
  })

  it('produces no finding for fallback-only vars (EMAIL_FROM, BACKEND_ENVIRONMENT)', () => {
    const findings = collectPreflightFindings({ env: fullEnv, siteUrlConfigured: true })
    const ids = findings.map(finding => finding.id)
    expect(ids).not.toContain('email-from')
    expect(ids).not.toContain('billing-environment')
  })
})

describe('formatPreflightSummary', () => {
  it('summarizes a fully configured environment', () => {
    const findings = collectPreflightFindings({ env: fullEnv, siteUrlConfigured: true })
    expect(formatPreflightSummary(findings)).toBe(`${findings.length} checks ✓`)
  })

  it('says when nothing ran', () => {
    expect(formatPreflightSummary([])).toBe('no checks ran')
  })

  it('counts one passing check in the singular', () => {
    expect(formatPreflightSummary([{ id: 'page-paths', status: 'pass' }])).toBe('1 check ✓')
  })

  it('counts problems and names them', () => {
    const findings = collectPreflightFindings({ env: { ...fullEnv, AUTH_SECRET: 'weak' }, siteUrlConfigured: false })
    expect(formatPreflightSummary(findings)).toContain('2 findings')
    expect(formatPreflightSummary(findings)).toContain('auth-secret')
  })
})

describe('needsSetup', () => {
  it('is about the required tier only: unset optional services are a designed state', () => {
    const optionalOnly = { AUTH_SECRET: fullEnv.AUTH_SECRET, SITE_URL: fullEnv.SITE_URL }
    expect(needsSetup(collectPreflightFindings({ env: optionalOnly, siteUrlConfigured: true }))).toBe(false)
    expect(needsSetup(collectPreflightFindings({ env: { SITE_URL: fullEnv.SITE_URL }, siteUrlConfigured: true }))).toBe(true)
    expect(needsSetup(collectPreflightFindings({ env: fullEnv, siteUrlConfigured: false }))).toBe(true)
  })
})

describe('names set on the deployment', () => {
  const finding = (findings: ReturnType<typeof collectPreflightFindings>, id: string) => findings.find(entry => entry.id === id)

  it('count as set when they are not visible here', () => {
    const findings = collectPreflightFindings({
      env: {},
      siteUrlConfigured: true,
      deployedNames: new Set(['AUTH_SECRET', 'SITE_URL', 'BILLING_ACCESS_TOKEN']),
    })
    expect(finding(findings, 'auth-secret')).toMatchObject({ status: 'pass', message: expect.stringContaining('set on the deployment') })
    expect(finding(findings, 'site-url')?.status).toBe('pass')
    expect(finding(findings, 'billing-access')).toMatchObject({ status: 'pass', message: expect.stringContaining('set on the deployment') })
    expect(finding(findings, 'email-transport')?.status).toBe('warn')
  })

  it('never hide a bad value that is visible here', () => {
    const findings = collectPreflightFindings({
      env: { AUTH_SECRET: 'secret', SITE_URL: 'not a url' },
      siteUrlConfigured: true,
      deployedNames: new Set(['AUTH_SECRET', 'SITE_URL']),
    })
    expect(finding(findings, 'auth-secret')?.status).toBe('fail')
    expect(finding(findings, 'site-url')?.status).toBe('fail')
  })
})
