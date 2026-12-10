import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'

// Composables are headless or domain, never both. A domain composable reads
// and acts on one domain and calls no other; a headless one returns what
// one component renders, and may compose domain composables to do it. So a
// composable that another composable calls must not itself call one: the
// call graph is one level deep.
//
// The graph reads every `use*` function of a domain's `composables/`,
// `components/` and `utils/` folders, as callers and as callees: a
// component's own state (`useAccessTab`) composes like a headless
// composable, and a helper outside `composables/` one level down counts as
// part of the function that calls it (`useUpgradeOffer` reads `usePricing`
// for whoever calls it). A function of the same file is part of its caller.

/**
 * The one composable two levels deep, until the billing shapes change:
 * `useBillingSection` composes `usePlanChange`, which composes `useBilling`,
 * `usePricing` and `useCampaign`. `usePlanChange` folds into
 * `useBilling().changePlan` and `usePricingTable` then, and leaves this list.
 */
const PENDING = new Set(['usePlanChange'])

/**
 * Every function that composes a domain composable, directly or through a
 * helper one level down: the 27 headless composables of `composables/`,
 * and the 17 component states and helpers of `components/` and `utils/`. A
 * new one joins the list on purpose.
 */
const COMPOSERS = [
  'useAcceptInvitation',
  'useAccessTab',
  'useAccountData',
  'useAdminChanges',
  'useAdminUsers',
  'useAdminWorkspaces',
  'useAnnouncementsTab',
  'useAppShell',
  'useAuthForm',
  'useBillingSection',
  'useCancelFlow',
  'useConnectionStatus',
  'useConsentPrompt',
  'useContactForm',
  'useCostsTab',
  'useFrameNotices',
  'useGate',
  'useGiftForm',
  'useGiftList',
  'useGrowthTab',
  'useHowDidYouHear',
  'useInboxTab',
  'useJobQueue',
  'useNotificationInbox',
  'useOnboardingFlow',
  'useOpenedConnection',
  'usePlanChange',
  'useProfileSettings',
  'useReauthenticateDialog',
  'useReferralInvite',
  'useReportForm',
  'useReportNotice',
  'useReportsTab',
  'useRevenueTab',
  'useSecuritySettings',
  'useSignInAlerts',
  'useSuppressionsTab',
  'useUpgradeOffer',
  'useUpgradePrompt',
  'useWaitlist',
  'useWaitlistTab',
  'useWebhooksTab',
  'useWithdrawalButton',
  'useWorkspaceSwitcher',
]

const ROOT = resolve(import.meta.dirname, '../..')
const RUNTIME = join(ROOT, 'src/runtime')
const FOLDERS = ['composables', 'components', 'utils']

function walk(folder: string): string[] {
  if (!existsSync(folder)) return []
  return readdirSync(folder).flatMap((name) => {
    const path = join(folder, name)
    if (statSync(path).isDirectory()) return walk(path)
    return path.endsWith('.ts') && !path.endsWith('.d.ts') ? [path] : []
  })
}

/** Every file of a domain's composables, components and utils (`core` is infrastructure, not a domain). */
function sourceFiles(): string[] {
  return readdirSync(RUNTIME, { withFileTypes: true })
    .filter(domain => domain.isDirectory() && domain.name !== 'core')
    .flatMap(domain => FOLDERS.flatMap(folder => walk(join(RUNTIME, domain.name, folder))))
}

const inComposables = (file: string) => relative(RUNTIME, file).split(/[\\/]/)[1] === 'composables'

/** A `use*` function, by name and file. */
interface Node { name: string, file: string }
const id = (node: Node) => `${node.name}@${relative(RUNTIME, node.file)}`

/** Each `use*` function of those files, with the `use*` functions it calls: of other files, and of its own. */
function readGraph() {
  const files = new Set(sourceFiles())
  const nodes = new Map<string, Node>()
  const across = new Map<string, Node[]>()
  const within = new Map<string, string[]>()
  for (const file of files) {
    const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true)
    const imported = new Map<string, Node>()
    for (const statement of source.statements) {
      if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) continue
      const target = statement.moduleSpecifier.text
      if (!target.startsWith('.')) continue
      const base = resolve(dirname(file), target).replace(/\.js$/, '')
      const path = existsSync(`${base}.ts`) ? `${base}.ts` : join(base, 'index.ts')
      const bindings = statement.importClause?.namedBindings
      if (!bindings || !ts.isNamedImports(bindings)) continue
      for (const element of bindings.elements) imported.set(element.name.text, { name: (element.propertyName ?? element.name).text, file: path })
    }
    const own = new Set<string>()
    for (const statement of source.statements) {
      if (ts.isFunctionDeclaration(statement) && statement.name && /^use[A-Z]/.test(statement.name.text)) own.add(statement.name.text)
      if (ts.isVariableStatement(statement)) {
        for (const declaration of statement.declarationList.declarations) {
          if (ts.isIdentifier(declaration.name) && /^use[A-Z]/.test(declaration.name.text)) own.add(declaration.name.text)
        }
      }
    }
    const visit = (node: ts.Node, owner: string | undefined): void => {
      let current = owner
      if (ts.isFunctionDeclaration(node) && node.name && own.has(node.name.text) && node.parent === source) current = node.name.text
      if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && own.has(node.name.text) && node.parent.parent.parent === source) current = node.name.text
      if (current && ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
        const callee = node.expression.text
        const caller = id({ name: current, file })
        if (own.has(callee) && callee !== current) within.set(caller, [...(within.get(caller) ?? []), id({ name: callee, file })])
        const target = imported.get(callee)
        if (target && /^use[A-Z]/.test(target.name) && files.has(target.file)) across.set(caller, [...(across.get(caller) ?? []), target])
      }
      ts.forEachChild(node, child => visit(child, current))
    }
    visit(source, undefined)
    for (const name of own) nodes.set(id({ name, file }), { name, file })
  }
  /** What a function calls in other files, its own file's functions followed as part of it. */
  const calls = (key: string, seen = new Set<string>()): Node[] => {
    if (seen.has(key)) return []
    seen.add(key)
    return [...(across.get(key) ?? []), ...(within.get(key) ?? []).flatMap(local => calls(local, seen))]
  }
  /** What a function reaches: what it calls, and what a helper outside `composables/` that it calls calls in turn. */
  const reach = (key: string): Node[] => calls(key).flatMap(callee => (inComposables(callee.file) ? [callee] : [callee, ...calls(id(callee))]))
  /** The domain composables of other files a function reaches. */
  const composed = (key: string): Node[] => {
    const file = nodes.get(key)?.file
    return reach(key).filter(target => inComposables(target.file) && target.file !== file)
  }
  return { nodes, reach, composed }
}

describe('composable calls', () => {
  const { nodes, reach, composed } = readGraph()
  const composers = [...nodes.keys()].filter(key => composed(key).length > 0)
  const nameOf = (key: string) => nodes.get(key)!.name

  it('finds every function that composes a domain composable, and only those', () => {
    expect([...new Set(composers.map(nameOf))].sort()).toEqual(COMPOSERS)
  })

  it('stay one level deep: a composable another one reaches reaches none itself', () => {
    const deeper = composers.flatMap(caller => reach(caller)
      .filter(target => inComposables(target.file) && !PENDING.has(target.name) && composed(id(target)).length > 0)
      .map(target => `${nameOf(caller)} reaches ${target.name}, which composes ${composed(id(target)).map(next => next.name).join(', ')}`))
    expect(deeper).toEqual([])
  })

  it('keeps no exception that no longer applies', () => {
    const reached = new Set(composers.flatMap(caller => reach(caller).map(target => target.name)))
    const stale = [...PENDING].filter(name => !reached.has(name) || !composers.some(key => nameOf(key) === name))
    expect(stale).toEqual([])
  })
})
