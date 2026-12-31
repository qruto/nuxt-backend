import { globSync, readFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'
import { COMPONENT_AREAS, PAGE_AREAS } from '../../scripts/docs-lookups/areas.mjs'

// Panels is where the package is tried, so a new feature belongs in it, or
// in REASONS below with why not. This holds two public surfaces to that:
// every option `defineBackend` takes, two levels deep, and every component
// an app may place. An option is shown once Panels' backend.ts sets it, a
// component once a page Panels serves renders it.

const rootDir = fileURLToPath(new URL('../..', import.meta.url))
const read = (path: string) => readFileSync(join(rootDir, path), 'utf8')

/** What Panels does not show, by the reason. A name that is shown, or gone, may not stay here. */
const REASONS: Record<string, string[]> = {
  'Panels has nothing to do when it happens: the hooks it sets show how one is written.': [
    'hooks.user:deleted', 'hooks.workspace:created', 'hooks.member:added', 'hooks.event:recorded',
    'hooks.credits:low', 'hooks.credits:exhausted', 'hooks.email:event', 'hooks.billing:event',
  ],
  'The default is what Panels wants, and another value would only change a number, a role or a rule.': [
    'auth.admin', 'account.grace', 'admin.adminRoles', 'admin.adminUserIds', 'events.workspaceRoles', 'email.retention', 'email.caps',
    'notifications.kinds', 'agents.tools', 'billing.giftLimit', 'billing.credits', 'ai.credits', 'referrals.hold', 'presence.limit',
    'apiKeys.prefix', 'apiKeys.maxPerWorkspace', 'apiKeys.maxDays', 'apiKeys.openapi',
  ],
  'It names a key, an address or a wrapper of the app\'s own, where the default reads the env or the package\'s.': [
    'auth.authConfig', 'billing.accessToken', 'billing.webhookSecret', 'billing.trustedOrigins', 'routes.billing', 'routes.email',
    'routes.ai', 'builders.query', 'builders.mutation', 'builders.action', 'builders.internalMutation',
  ],
  'It sends to a system of a customer\'s own, and there is no packaged page yet where a workspace adds one.': ['webhooks.events'],
  'Panels asks for no age and no consent: it is there to be tried.': ['account.consents', 'account.minimumAge'],
  'Anyone may sign in, and everyone gets the packaged workspaces.': ['auth.canSignIn', 'auth.workspaces', 'auth.authOptions'],
  'Panels starts open to everyone. An administrator who closes it gets the packaged waitlist and invitations, by their defaults.': [
    'access.waitlist', 'access.domains', 'access.workspaceInvitations', 'access.memberTickets',
  ],
  'The packaged emails go out as they are, in the languages the package has.': [
    'email.templates', 'email.messages', 'email.defaultLocale', 'email.localePaths',
  ],
  'It needs a receiving domain or contacts at the email provider, and the sample data mails test addresses alone.': ['email.inbound', 'email.contactProperties'],
  'Panels writes a sequence of its own for a new account (onSignup), in place of the ready-made flows.': ['email.lifecycle'],
  'The workspace pays, on one plan at a time, and the buyer brings the discount.': [
    'billing.billTo', 'billing.resolveEntity', 'billing.multipleSubscriptions', 'billing.canGift', 'billing.checkoutDiscount',
  ],
  'Panels draws in a queue that takes credits, signed in: it streams no text, and names its model in the job.': [
    'ai.model', 'ai.cors', 'ai.budget', 'ai.streamTimeout', 'ai.streamRetention', 'ai.guest', 'ai.gateway', 'ai.inferenceRegion', 'ai.zeroDataRetention', 'ai.routes',
  ],
  'A smaller piece for a page of the app\'s own; the packaged pricing, settings and legal pages have the same thing.': [
    'BillingCheckoutLink', 'BillingPortalLink', 'LegalDetail', 'LegalVersion',
  ],
  'Nothing is closed to the free plan: Studio only draws sooner, and without credits the page goes to pricing.': ['UpgradePrompt'],
}
const LEFT_OUT = new Set(Object.values(REASONS).flat())

/** Every option of `defineBackend`, as `domain` or `domain.option`: the type checker's answer, so aliases and unions count. */
function backendOptions(): string[] {
  const file = join(rootDir, 'src/convex/server.ts')
  const program = ts.createProgram([file], { module: ts.ModuleKind.Preserve, moduleResolution: ts.ModuleResolutionKind.Bundler, target: ts.ScriptTarget.ESNext, strict: true, skipLibCheck: true, noEmit: true, types: [] })
  const checker = program.getTypeChecker()
  const options = program.getSourceFile(file)!.statements.find(each => ts.isInterfaceDeclaration(each) && each.name.text === 'BackendOptions')!
  return checker.getTypeAtLocation(options).getProperties().flatMap((domain) => {
    // The generated config's three: a path, a brand or a label is not a feature.
    if (['paths', 'brand', 'labels'].includes(domain.name)) return []
    const type = checker.getNonNullableType(checker.getTypeOfSymbolAtLocation(domain, options))
    const names = new Set((type.isUnion() ? type.types : [type]).flatMap(part => part.getProperties().map(option => option.name)))
    return names.size > 0 ? [...names].map(name => `${domain.name}.${name}`) : [domain.name]
  })
}

/** The options Panels' `defineBackend` call sets, named the same way; a domain it sets counts itself too. */
function optionsSet(): Set<string> {
  const source = ts.createSourceFile('backend.ts', read('templates/panels/backend/backend.ts'), ts.ScriptTarget.Latest, true)
  const set = new Set<string>()
  const nameOf = (property: ts.ObjectLiteralElementLike) => property.name && (ts.isStringLiteral(property.name) ? property.name.text : property.name.getText())
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && node.expression.getText() === 'defineBackend') {
      for (const domain of (node.arguments[0] as ts.ObjectLiteralExpression).properties) {
        const name = nameOf(domain)
        if (!name) continue
        set.add(name)
        if (ts.isPropertyAssignment(domain) && ts.isObjectLiteralExpression(domain.initializer)) {
          for (const option of domain.initializer.properties) set.add(`${name}.${nameOf(option)}`)
        }
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return set
}

/** The components a page Panels serves renders, its own pages and the packaged ones, through the components inside them. */
function componentsShown(): Set<string> {
  const packaged = new Map(globSync('src/runtime/**/*.vue', { cwd: rootDir }).map(file => [basename(file, '.vue'), file]))
  const queue = [
    ...globSync('templates/panels/app/**/*.vue', { cwd: rootDir }),
    ...globSync('src/runtime/pages/*.vue', { cwd: rootDir }),
    // A refusal's page.
    'src/runtime/shell/components/ErrorPage.vue',
  ]
  const shown = new Set<string>()
  for (const file of queue) {
    // A component named in a comment is not shown.
    const code = read(file).replaceAll(/\/\*[\s\S]*?\*\/|<!--[\s\S]*?-->|^\s*\/\/.*$/gm, '')
    for (const [, tag] of code.matchAll(/(?:<|resolveComponent\(')([A-Z]\w+)/g)) {
      const next = packaged.get(tag!)
      if (!next || shown.has(tag!)) continue
      shown.add(tag!)
      queue.push(next)
    }
  }
  return shown
}

describe('Panels shows every feature, or says why not', () => {
  const surfaces = {
    'the options of defineBackend': { all: backendOptions(), shown: optionsSet() },
    'the components': { all: Object.keys(COMPONENT_AREAS), shown: componentsShown() },
  }

  it.each(Object.entries(surfaces))('%s', (_, { all, shown }) => {
    expect(all.length).toBeGreaterThan(20)
    expect(all.filter(name => !shown.has(name) && !LEFT_OUT.has(name)), 'show it in templates/panels, or add it to REASONS').toEqual([])
  })

  it('leaves out nothing it shows, and nothing the package no longer has', () => {
    const { all, shown } = Object.values(surfaces).reduce((a, b) => ({ all: [...a.all, ...b.all], shown: new Set([...a.shown, ...b.shown]) }))
    expect([...LEFT_OUT].filter(name => shown.has(name) || !all.includes(name))).toEqual([])
  })

  it('keeps every packaged page', () => {
    // `pages.<key>: false` in nuxt.config.ts turns one off.
    const off = [...read('templates/panels/nuxt.config.ts').matchAll(/\b(\w+): false\b/g)].map(([, key]) => key!)
    expect(Object.keys(PAGE_AREAS).filter(key => off.includes(key))).toEqual([])
  })
})
