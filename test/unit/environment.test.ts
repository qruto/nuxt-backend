import { afterEach, describe, expect, it, vi } from 'vitest'
import { stage as appEnvironment } from 'nuxt-backend/app'
import { backendEnvironment, contactMailbox, logsOtp, undeliverableReason } from '../../src/convex/core/delivery'
import { BACKEND_ENVIRONMENTS, billingEnvironment, isLive, logsSignInCodes, parseBackendEnvironment, publishesDevInbox, requiresPasskeyOnlyAdmins, trustsLocalOrigins } from '../../src/convex/core/environment'
import { devInboxFinding, type ProductionPosture } from '../../src/cli/posture'

// BACKEND_ENVIRONMENT is the one variable that says what kind of deployment
// the backend runs on. Every mode follows from it, so these tests hold each
// value to the table the docs print:
//
//   development  test mode  sandbox     local origins trusted  codes logged
//   preview      test mode  sandbox     no                     no
//   sandbox      test mode  sandbox     no                     no
//   production   live       live        no                     no

describe('BACKEND_ENVIRONMENT', () => {
  it('takes four kinds of deployment', () => {
    expect(BACKEND_ENVIRONMENTS).toEqual(['development', 'preview', 'sandbox', 'production'])
  })

  it.each([
    ['development', false, 'sandbox', true, true],
    ['preview', false, 'sandbox', false, false],
    ['sandbox', false, 'sandbox', false, false],
    ['production', true, 'production', false, false],
  ] as const)('decides every mode at once for %s', (name, live, billing, local, codes) => {
    const environment = parseBackendEnvironment(name)
    expect(isLive(environment)).toBe(live)
    expect(billingEnvironment(environment)).toBe(billing)
    expect(trustsLocalOrigins(environment)).toBe(local)
    expect(logsSignInCodes(environment)).toBe(codes)
  })

  it('reads an unset or unknown value as no kind, which keeps every provider in its test mode and trusts nothing local', () => {
    for (const value of [undefined, null, '', ' ', 'prod', 'Production', 'dev', 'staging', 'true']) {
      const environment = parseBackendEnvironment(value)
      expect(environment, String(value)).toBeUndefined()
      expect(isLive(environment)).toBe(false)
      expect(billingEnvironment(environment)).toBe('sandbox')
      expect(trustsLocalOrigins(environment)).toBe(false)
      expect(logsSignInCodes(environment)).toBe(false)
    }
  })

  it('ignores the whitespace around a value', () => {
    expect(parseBackendEnvironment(' production\n')).toBe('production')
  })
})

describe('the deployment reading it', () => {
  afterEach(() => vi.unstubAllEnvs())

  it('reads the variable where the Convex runtime puts it', () => {
    expect(backendEnvironment()).toBeUndefined()
    vi.stubEnv('BACKEND_ENVIRONMENT', 'sandbox')
    expect(backendEnvironment()).toBe('sandbox')
  })

  it('is the one an app reads from nuxt-backend/app, which the package reads too', () => {
    expect(appEnvironment).toBe(backendEnvironment)
    vi.stubEnv('BACKEND_ENVIRONMENT', ' preview ')
    expect(appEnvironment()).toBe('preview')
    vi.stubEnv('BACKEND_ENVIRONMENT', 'staging')
    expect(appEnvironment()).toBeUndefined()
  })

  it('prints sign-in codes on a development deployment alone', () => {
    for (const [value, logs] of [['development', true], ['preview', false], ['sandbox', false], ['production', false], ['1', false], ['', false]] as const) {
      vi.stubEnv('BACKEND_ENVIRONMENT', value)
      expect(logsOtp(), value).toBe(logs)
    }
  })

  it('sends to every address on production only, and to the provider\'s test addresses elsewhere', () => {
    vi.stubEnv('EMAIL_API_KEY', 're_key')
    vi.stubEnv('EMAIL_FROM', 'Acme <hello@acme.dev>')
    for (const value of ['development', 'preview', 'sandbox', '']) {
      vi.stubEnv('BACKEND_ENVIRONMENT', value)
      expect(undeliverableReason('ada@example.com'), value).toBe('test-mode')
      expect(undeliverableReason('delivered+ada@resend.dev'), value).toBeNull()
    }
    vi.stubEnv('BACKEND_ENVIRONMENT', 'production')
    expect(undeliverableReason('ada@example.com')).toBeNull()
  })

  // `setupEmail({ contact: { to } })`: one setting for every deployment.
  it('copies a contact message to the sandbox inbox on development, and to the team\'s mailbox anywhere else', () => {
    for (const value of BACKEND_ENVIRONMENTS) {
      vi.stubEnv('BACKEND_ENVIRONMENT', value)
      // A test address of the provider's is kept, and no mailbox means no copy.
      expect(contactMailbox('bounced@resend.dev'), value).toBe('bounced@resend.dev')
      expect(contactMailbox(undefined), value).toBeUndefined()
      expect(contactMailbox('  '), value).toBeUndefined()
    }
    vi.stubEnv('BACKEND_ENVIRONMENT', 'development')
    expect(contactMailbox(' Support@Acme.dev ')).toBe('delivered@resend.dev')
    // A sandbox's dev inbox is a public page: a visitor's message never goes where anyone may read it.
    for (const value of ['production', 'preview', 'sandbox', '']) {
      vi.stubEnv('BACKEND_ENVIRONMENT', value)
      expect(contactMailbox(' Support@Acme.dev '), value).toBe('support@acme.dev')
    }
  })

  // `contact: { to: 'delivered@resend.dev' }`, as the docs once suggested, on a public demo (`deploy --sandbox` sets the flag).
  it('sends no copy to a test address the deployment\'s public dev inbox would show to anyone', () => {
    vi.stubEnv('EMAIL_DEV_INBOX', '1')
    for (const value of ['sandbox', 'preview']) {
      vi.stubEnv('BACKEND_ENVIRONMENT', value)
      expect(contactMailbox('delivered@resend.dev'), value).toBeUndefined()
      expect(contactMailbox('Delivered+Team@resend.dev'), value).toBeUndefined()
      expect(contactMailbox('team@acme.dev'), value).toBe('team@acme.dev')
    }
    // Development's own inbox is where its copies go; production publishes none.
    for (const value of ['development', 'production']) {
      vi.stubEnv('BACKEND_ENVIRONMENT', value)
      expect(contactMailbox('delivered@resend.dev'), value).toBe('delivered@resend.dev')
    }
    vi.stubEnv('EMAIL_DEV_INBOX', '')
    vi.stubEnv('BACKEND_ENVIRONMENT', 'sandbox')
    expect(contactMailbox('delivered@resend.dev')).toBe('delivered@resend.dev')
  })
})

describe('the dev inbox\'s page reader', () => {
  it('answers only with EMAIL_DEV_INBOX=1 on a deployment that says it is not production', () => {
    expect(['development', 'preview', 'sandbox'].map(kind => publishesDevInbox(parseBackendEnvironment(kind), '1'))).toEqual([true, true, true])
    expect(publishesDevInbox('production', '1')).toBe(false)
    expect(publishesDevInbox(undefined, '1')).toBe(false)
    expect(publishesDevInbox('development', undefined)).toBe(false)
    expect(publishesDevInbox('development', 'true')).toBe(false)
  })
})

describe('administrators use a passkey', () => {
  it('on a sandbox, and on a preview whose dev inbox is public', () => {
    const asked = (inbox: string | undefined) => [...BACKEND_ENVIRONMENTS, undefined].filter(kind => requiresPasskeyOnlyAdmins(kind, inbox))
    expect(asked('1')).toEqual(['preview', 'sandbox'])
    expect(asked(undefined)).toEqual(['sandbox'])
    expect(asked('true')).toEqual(['sandbox'])
  })
})

describe('doctor on EMAIL_DEV_INBOX', () => {
  const posture = (environment: string) => ({ environment, siteOrigin: 'unset', email: 'unset' }) as unknown as ProductionPosture

  it('passes set outside production', () => {
    expect(devInboxFinding({ prod: false, posture: null })).toMatchObject({ id: 'deployment-email-dev-inbox', status: 'pass' })
    expect(devInboxFinding({ prod: true, posture: posture('sandbox') })).toMatchObject({ status: 'pass', message: expect.stringContaining('on a sandbox deployment') })
  })

  it('warns when it is set with BACKEND_ENVIRONMENT=production, naming the removal', () => {
    expect(devInboxFinding({ prod: true, posture: posture('production') })).toMatchObject({ status: 'warn', fixHint: 'Remove it: npx convex env remove --prod EMAIL_DEV_INBOX' })
    // Production whose kind is unset, or unread, says nothing of a sandbox: it warns too.
    expect(devInboxFinding({ prod: true, posture: posture('unset') }).status).toBe('warn')
  })
})
