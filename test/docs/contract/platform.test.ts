import { existsSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { BACKEND_PAGE_DEFS } from '../../../src/pages'
import { DEFAULT_LIMITS } from 'nuxt-backend/rate-limit'
import { DEFAULT_HEALTH_PATH, HEALTH_ROUTE } from '#hub/constants'
import { MAINTENANCE_INTERVAL_MS, MAINTENANCE_JOB } from '../../../src/convex/components/backend/maintenance'
import { ALERT_TAG, MONITORING_TAGS, monitorSlug, REPORT_TIMEOUT_MS } from '../../../src/convex/monitoring'
import { AI_SPEND_BASELINE_DAYS, AI_SPEND_FACTOR, AI_SPEND_FLOOR_USD, ALERTS_JOB, EMAIL_QUOTA_THRESHOLDS } from '../../../src/convex/components/backend/alerts'
import { AI_COST_RETENTION_MS } from '../../../src/convex/components/backend/costs'
import { LOG_LEVELS, REPLAY, tracesSampleRate } from '../../../src/runtime/monitoring/sdk/preset'
import { LOCAL_LOG_LIMIT } from '../../../src/runtime/monitoring/report'
import { repositoryFiles } from '../../helpers/repository-files'
import { aheadOfCode, at, contentFile, documentedKeys, interfaceKeys, read, walk } from '../helpers'
import { handWritten, prose } from './shared'

// The docs contract (shared.ts says what it holds) for the platform: module
// options, the errors reference, stability, the README and the contributor
// docs, links, templates, DevTools, monitoring, the ecosystem page, and
// nothing that describes the repository as it no longer is or names what 0.2
// removed.

const README = read('README.md')
const STABILITY = read('STABILITY.md')
const CONTRIBUTING = read('CONTRIBUTING.md')
const manifest = JSON.parse(read('package.json')) as { engines: { node: string }, peerDependencies: Record<string, string> }

/** The anchors a page's headings get, the way the site writes them. */
const anchors = (markdown: string) => [...markdown.matchAll(/^#{1,6} (.+)$/gm)].map(([, text]) => text!
  .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
  .toLowerCase()
  .replace(/[^\w\s-]/g, '')
  .trim()
  .replace(/\s+/g, '-')
  .replace(/^(\d)/, '_$1'))

/** Why a docs route with an optional `#anchor` lands nowhere: the page or the heading it misses; `undefined` when it lands. */
function pageMisses(target: string): string | undefined {
  const [route, anchor] = target.split('#') as [string, string | undefined]
  let page: string
  try {
    page = read(contentFile(route))
  }
  catch {
    return `${target}: no page`
  }
  return anchor && !anchors(page).includes(anchor) ? `${target}: no heading #${anchor}` : undefined
}

/** Every file git would commit: what a link to a file on main may name. */
const committed = repositoryFiles()

/** Every text file git would commit but the vendored agent skills, the tests and the generated changelog. */
function linkingFiles(): string[] {
  return committed.filter(file => /\.(?:json|md|mjs|ts|vue|ya?ml)$/.test(file)
    && !/^(?:\.agents|\.claude|test)\//.test(file)
    && !/(?:^|\/)CHANGELOG\.md$/.test(file))
}

/** Whether a file on main, or a folder (`tree/main/…`), is one git would commit: never build output or an ignored file. */
const onMain = (path: string): boolean => {
  const target = path.replace(/\/$/, '')
  return committed.includes(target) || committed.some(file => file.startsWith(`${target}/`))
}

describe('module options', () => {
  const keys = interfaceKeys(at('src/module.ts'), 'ModuleOptions')
  const reference = read(contentFile('/docs/reference/configuration/module-options'))

  it('reads the interface', () => {
    expect(keys).toContain('devtools')
    expect(keys.length).toBeGreaterThanOrEqual(5)
  })

  it.each(keys)('`%s` is in the module options page (fields and interface) and STABILITY.md', (key) => {
    expect(documentedKeys(reference, 'interface ModuleOptions {'), `the module options interface block lacks ${key}`).toContain(key)
    expect(documentedKeys(reference, '## Options'), `the module options field group lacks ${key}`).toContain(key)
    expect(STABILITY, `STABILITY.md's configuration surface lacks \`${key}\``).toContain(`\`${key}\``)
  })
})

describe('the errors reference', () => {
  // A 429 from a package limit names it in `limit`; the reference lists the
  // names a refusal can carry. The agent endpoint's `mcp` limit answers in
  // its own OAuth-style body, which names none.
  it('names every default limit a rate_limited refusal can carry', () => {
    const page = read('website/content/docs/10.reference/08.backend/5.errors.md')
    const list = page.slice(page.indexOf('A `rate_limited` from a package limit')).split('\n\n')[0]!
    for (const name of Object.keys(DEFAULT_LIMITS).filter(name => name !== 'mcp')) expect(list, name).toContain(`\`${name}\``)
  })
})

describe('stability', () => {
  it('states the convex and vue peer ranges as declared', () => {
    for (const [pkg, range] of Object.entries(manifest.peerDependencies)) {
      if (pkg === 'convex-test') continue
      expect(STABILITY, `STABILITY.md does not state the ${pkg} peer range ${range}`).toContain(`\`${range}\``)
    }
  })

  it('lists every peer with its declared range under Supported versions', () => {
    const section = STABILITY.slice(STABILITY.indexOf('## Supported versions'))
    for (const [pkg, range] of Object.entries(manifest.peerDependencies)) {
      // A pipe inside a table cell is written `\|`.
      const cell = range.replaceAll('|', '\\|')
      expect(section, `STABILITY.md's Supported versions table lacks ${pkg} ${range}`).toContain(`| \`${pkg}\` | \`${cell}\` |`)
    }
  })

  it('states the Nuxt and Node floors under Supported versions', () => {
    const section = STABILITY.slice(STABILITY.indexOf('## Supported versions'))
    const nuxtRange = read('src/module.ts').match(/compatibility: \{ nuxt: '([^']+)' \}/)?.[1]
    expect(nuxtRange).toBeTruthy()
    expect(section).toContain(`Nuxt \`${nuxtRange}\``)
    expect(section).toContain(`Node \`${manifest.engines.node}\``)
  })

  it('offers the registry the Nuxt range the module declares', () => {
    const nuxtRange = read('src/module.ts').match(/compatibility: \{ nuxt: '([^']+)' \}/)?.[1]
    expect(read('.github/registry/backend.yml')).toContain(`nuxt: '${nuxtRange}'`)
  })

  it('names the 0.x line, not a version that never shipped', () => {
    expect(STABILITY).toContain('## The 0.x line')
    expect(STABILITY).not.toMatch(/0\.1 line/)
  })
})

describe('contributor docs cite real CI jobs', () => {
  const jobIds = new Set([...read('.github/workflows/ci.yml').matchAll(/^ {2}([a-z-]+):$/gm)].map(m => m[1]!))
  const hooksTable = CONTRIBUTING.match(/\| Hook \| Runs \| Mirrors[\s\S]*?\n\n/)?.[0] ?? ''
  const cited = [...hooksTable.matchAll(/`([a-z-]+)`(?: \(| \|)/g)].map(m => m[1]!).filter(id => jobIds.has(id) || ['static', 'test'].includes(id))
  const inHooks = ['.githooks/pre-commit', '.githooks/pre-push'].flatMap(f => [...read(f).matchAll(/`([a-z-]+)` job/g)].map(m => m[1]!))

  it('reads the workflow', () => {
    expect(jobIds.has('static')).toBe(true)
    expect(jobIds.has('all-checks')).toBe(true)
    expect(inHooks.length).toBeGreaterThan(2)
  })

  it.each([...new Set([...cited, ...inHooks])])('`%s` is a job in ci.yml', (job) => {
    expect(jobIds.has(job), `CONTRIBUTING.md or a git hook cites a \`${job}\` job; ci.yml has ${[...jobIds].join(', ')}`).toBe(true)
  })

  it('the aggregate check is the name the ruleset requires', () => {
    expect(read('.github/workflows/ci.yml')).toContain('name: All checks passed')
    expect(read('.github/rulesets/main-pr-gate.json')).toContain('All checks passed')
  })
})

describe('README', () => {
  it('links the docs site absolutely and serves its hero from an absolute URL', () => {
    // npm renders the README: a root-relative docs link 404s there, a
    // relative image never loads.
    expect(README).not.toContain('](./website/content/')
    expect(README).not.toMatch(/\]\(\/[a-z]/)
    for (const src of README.matchAll(/(?:srcset|src)="([^"]+)"/g)) expect(src[1], 'npm does not rewrite relative image sources').toMatch(/^https:\/\//)
  })

  it('states the Nuxt and Node floors the module enforces', () => {
    const nuxtFloor = read('src/module.ts').match(/nuxt: '(?:>=|\^)(\d+\.\d+)/)?.[1]
    const nodeFloor = manifest.engines.node.match(/>=(\d+\.\d+)/)?.[1]
    expect(nuxtFloor && nodeFloor).toBeTruthy()
    expect(README).toMatch(new RegExp(`Nuxt\\s*(>=|≥)\\s*${nuxtFloor!.replace('.', '\\.')}`))
    expect(README).toMatch(new RegExp(`Node\\s*(>=|≥)\\s*${nodeFloor!.replace('.', '\\.')}`))
  })
})

/** The first code span of each line in every run of `- \`name\`` list items at one indent. */
function nameRuns(text: string, indent: string): string[][] {
  const runs: string[][] = [[]]
  for (const line of text.split('\n')) {
    const name = line.startsWith(`${indent}- \``) ? line.slice(indent.length + 3).split('`')[0]! : undefined
    if (name !== undefined) runs.at(-1)!.push(name)
    else if (runs.at(-1)!.length > 0) runs.push([])
  }
  return runs.filter(run => run.length > 1)
}

describe('shared lists hold one name per line, sorted', () => {
  // Most pull requests add a name to these lists. One per line, in order,
  // two additions land on different lines instead of in a merge conflict.
  const section = (heading: string) => README.slice(README.indexOf(heading), README.indexOf('\n### ', README.indexOf(heading) + 1))
  const runs = [
    ...nameRuns(STABILITY, '  ').map(run => ['STABILITY.md', run] as const),
    ...['### Composables', '### Components', '### Server (Nitro)'].flatMap(heading => nameRuns(section(heading), '').map(run => [`README.md ${heading}`, run] as const)),
  ]

  it('finds the lists', () => {
    expect(runs.length).toBeGreaterThanOrEqual(12)
  })

  it.each(runs.map(([file, run]) => [`${file}: ${run[0]} …`, run] as const))('%s', (_label, run) => {
    expect(run).toEqual([...run].sort())
  })
})

describe('nothing describes the repository as it no longer is', () => {
  const files = [...prose, at('CONTRIBUTING.md'), at('AGENTS.md'), at('RELEASE.md'), at('SECURITY.md'), at('commitlint.config.js'), ...walk('.github', ['.yml', '.yaml', '.md']), ...walk('scripts', ['.mjs', '.js']), ...walk('src', ['.ts'])]
  it.each([
    ['link:../nuxt-convex-module', 'the base module installs from npm'],
    ['simple-git-hooks', 'hooks live in .githooks/'],
    ['RELEASING.md', 'the release document is RELEASE.md'],
    ['public-hoist-pattern[]', 'pnpm 11 reads publicHoistPattern from pnpm-workspace.yaml'],
    ['examples/minimal', 'the starter app is templates/starter'],
    ['nuxi init -t', 'templates are created with `create nuxt`'],
    ['nuxi module add', 'the Nuxt CLI is `nuxt` now: `npx nuxt module add`'],
    ['nuxi init', 'apps are created with `create nuxt`'],
    ['nuxt-backend/component/convex.config', 'the component is `nuxt-backend/convex.config`, the name every Convex component uses'],
  ])('no file still says %s (%s)', (needle) => {
    const offenders = files.filter(file => read(file).includes(needle)).map(file => file.replace(`${process.cwd()}/`, ''))
    expect(offenders).toEqual([])
  })
})

describe('nothing names what 0.2 removed', () => {
  // The changelog records each removal, and the Upgrade page as 0.2.1
  // published it says what to do instead; nothing else may still offer it.
  // A later removal is on the Upgrade page and in the rename map
  // (src/guidance/renames/, and upgrade.md and the wrong-name list of the
  // skill, generated from it), held to the page by
  // test/docs/agent-guidance.test.ts.
  const record = [contentFile('/docs/ship/releases/upgrade'), contentFile('/docs/ship/releases/changelog'), 'src/guidance/renames/', 'skills/nuxt-backend-upgrade/references/upgrade.md']
  const offered = (file: string) => read(file).replace(/<!-- generated:wrong-names -->[\s\S]*?<!-- \/generated:wrong-names -->/, '')
  // The playground's app code too: it is what a reader copies from.
  const built = (path: string) => /\/(?:node_modules|\.nuxt|\.output|\.data|_generated)(?:\/|$)/.test(path)
  const playground = [...walk('website/pages', ['.vue', '.ts'], built), ...walk('website/components', ['.vue', '.ts'], built), ...walk('website/layouts', ['.vue'], built), ...walk('website/backend', ['.ts'], built), ...walk('templates/panels', ['.vue', '.ts'], built)]
  const files = [...prose, at('AGENTS.md'), at('CONTRIBUTING.md'), at('STABILITY.md'), ...walk('src', ['.ts', '.vue']), ...walk('skills', ['.md']), ...playground]
    .filter(file => !record.some(page => page.endsWith('/') ? file.includes(page) : file.endsWith(page)))
  // Where a removed name is someone else's to keep, needle by needle: a
  // directory that speaks a provider's own names, never the package's.
  const owners: Record<string, string[]> = {}
  // UIKIT brings `css: false` and `pages.<key>: false` back: a page that
  // documents the 0.2.0 UI ahead of the code (`plannedBy` or `changedBy:
  // UIKIT`) may show them. Drop this once UIKIT lands and the rows go.
  const returning = new Set(['css: false'])
  const byUikit = (file: string) => /^(?:plannedBy|changedBy): UIKIT$/m.test(read(file).split(/\n---\n/)[0]!)
  const exempt = (file: string, needle: string) => (owners[needle] ?? []).some(dir => file.includes(dir)) || (returning.has(needle) && byUikit(file))
  /** A needle as a whole word where it starts or ends in one: `useCount` is not `useCountdown`. */
  const offers = (text: string, needle: string) => new RegExp(`${/^\w/.test(needle) ? '\\b' : ''}${needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}${/\w$/.test(needle) ? '\\b' : ''}`).test(text)

  it('matches a needle as a whole word', () => {
    expect(offers('const n = useCount(q)', 'useCount')).toBe(true)
    expect(offers('const { count } = useCountdown(10)', 'useCount')).toBe(false)
    expect(offers('if (delivery.isError.value) …', 'isError.value')).toBe(true)
    expect(offers('pages: false', 'pages: false')).toBe(true)
  })

  it.each([
    ['installation: \'local\'', 'the local installation'],
    ['--installation', 'the local installation'],
    ['nuxt-backend/component/', 'the component\'s schema and function modules as subpaths'],
    ['templates:generate', 'the generated re-export lists of the local installation'],
    ['mcp: false', 'the agent surface is always on'],
    ['workspaces: false', 'workspaces are always on'],
    ['organization: false', 'workspaces are always on'],
    ['admin: false', 'roles are always on'],
    ['personal: false', 'every user gets a personal workspace'],
    ['tools.builtin', 'every built-in tool ships, gated by its scope'],
    ['builtinToolEnabled', 'every built-in tool ships, gated by its scope'],
    ['pages: false', 'every module page mounts'],
    ['backend.loginPath', 'the auth middleware follows pages.login'],
    ['nuxt-backend/ui.css', 'the module adds the stylesheet'],
    ['nuxt-backend/auth.css', 'the module adds the stylesheet'],
    ['deliveryLog', 'every webhook delivery is logged'],
    ['benefitMetadataTtlMs', 'the benefit metadata TTL is fixed'],
    ['offerPasskey', 'the passkey step is always offered'],
    ['welcomeEmail', 'the packaged welcome always sends'],
    ['createAuthOptions', 'setupAuth is the one auth factory'],
    ['createBetterAuth', 'setupAuth is the one auth factory'],
    ['makeAuthApi', 'setupAuth is the one auth factory'],
    ['CreateBetterAuthOptions', 'SetupAuthOptions holds every option'],
    ['defaultEmailTemplates', 'an override receives its default'],
    ['integrations: {', 'setupAuth takes its integrations at the top level'],
    ['integrations.email', 'setupAuth takes its integrations at the top level'],
    ['sendVerificationEmail', 'every address is verified by code'],
    ['email-change-requested', 'an email change is by code: email-changed'],
    ['verification-sent', 'every address is verified by code'],
    ['`emailTemplates`', 'the templates live on setupEmail'],
    ['emailTemplates:', 'the templates live on setupEmail'],
    ['giftEmail', 'the gift email is the gift template on setupEmail'],
    ['AuthEmailSender', 'setupAuth sends through the setupEmail instance'],
    ['AuthEmailTemplates', 'the templates live on setupEmail'],
    ['gift_email_unsent', 'the gift email goes through the email instance'],
    ['useCount', 'useAggregate is the one aggregate composable'],
    ['isError.value', 'useEmailStatus says isFailed'],
    ['isClaiming', 'useGifts says isPending'],
    ['pendingUpdate.value', 'useBilling says pendingChange'],
    ['pausedAt', 'useBilling reads isPaused and resumesAt'],
    ['useCredits(\'', 'useCredits takes { meter }'],
    ['UseBackendAuthService', 'useAuth returns UseAuthReturn'],
    ['flow.pending', 'useLoginFlow says isPending'],
    ['emailChange.pending', 'useEmailChange says isPending'],
    ['api.email.send', 'the scaffolded send is internal: internal.email.send, or sendAsAdmin from the browser'],
  ])('no file still offers %s (%s)', (needle) => {
    const offenders = files.filter(file => !exempt(file, needle) && offers(offered(file), needle)).map(file => file.replace(`${process.cwd()}/`, ''))
    expect(offenders).toEqual([])
  })

  // A page key takes a path, or `false` to turn the page off (UIKIT, docs v3);
  // 0.1 also took `true`. A needle per spelling missed `profile: true` inside
  // a `pages: { … }` sample, so every `pages: {` block is read as code, braces
  // balanced, for a page key set to `true`, and prose for a `pages.<key>:` one.
  const pageKeys = new Set<string>(BACKEND_PAGE_DEFS.map(def => def.key))
  function booleanPageValues(text: string): string[] {
    const found = [...text.matchAll(/\bpages\.(?:<\w+>|\w+)\s*:\s*true\b/g)].map(([entry]) => entry)
    for (const match of text.matchAll(/\bpages\s*:\s*\{/g)) {
      const open = match.index + match[0].length - 1
      let close = open
      for (let depth = 0; close < text.length; close++) {
        if (text[close] === '{') depth++
        else if (text[close] === '}' && --depth === 0) break
      }
      const entries = [...text.slice(open, close).matchAll(/\b(\w+)\s*:\s*true\b/g)]
      found.push(...entries.filter(([, key]) => pageKeys.has(key!)).map(([entry]) => entry))
    }
    return found
  }

  it('reads a page turned on with `true` wherever docs could show one', () => {
    expect(booleanPageValues('```ts\nbackend: {\n  pages: {\n    pricing: \'/plans\',\n    profile: true,       // on\n    gifts: false,        // off: allowed\n  },\n}\n```')).toEqual(['profile: true'])
    expect(booleanPageValues('A page enabled with `pages.<key>: true`, or `pages.login: true`; `pages.gifts: false` turns one off.')).toEqual(['pages.<key>: true', 'pages.login: true'])
    expect(booleanPageValues('pages: { acceptInvitation: true, agentConsent: \'/consent\' }')).toEqual(['acceptInvitation: true'])
    expect(booleanPageValues('pages: { pricing: \'/plans\' }, devtools: { enabled: true }, autoClaim: false')).toEqual([])
  })

  it('no file shows a page turned on with `true` (every page mounts unless turned off)', () => {
    const offenders = files.flatMap(file => booleanPageValues(read(file)).map(entry => `${file.replace(`${process.cwd()}/`, '')}: ${entry}`))
    expect(offenders).toEqual([])
  })
})

describe('the docs links the module prints', () => {
  // An error or a warning links its docs section by URL: each one lands on a
  // page that exists, at a heading it has.
  const links = [...new Set(walk('src', ['.ts', '.vue']).flatMap(file => [...read(file).matchAll(/https:\/\/nuxt-backend\.dev(\/docs\/[\w/-]*\w(?:#[\w-]+)?)/g)].map(([, target]) => target!)))]

  it('finds them', () => {
    expect(links).toEqual(expect.arrayContaining([
      '/docs/reference/configuration/module-options#page-keys',
      '/docs/reference/configuration/module-options#removed-options',
      '/docs/build/ui/pages#caches',
    ]))
  })

  it.each(links)('%s', (target) => {
    expect(pageMisses(target)).toBeUndefined()
  })
})

describe('the links to this repository and to the docs site', () => {
  // The weekly link check leaves both to this test (lychee.toml): each names
  // this very checkout, a file on main or a page under website/content, so
  // the checkout answers for it the day it is written, where the live site
  // would only answer once it deploys, and github.com with 503s when asked
  // for all of them at once (issue #96).
  const linked = linkingFiles().map(file => [file, read(file)] as const)
  const pages = [...new Set(linked.flatMap(([, text]) => [...text.matchAll(/https:\/\/nuxt-backend\.dev(?:\/raw)?(\/docs\/[\w/-]*\w)(?:\.md)?(#[\w-]+)?/g)].map(([, route, anchor]) => `${route}${anchor ?? ''}`)))]
  const files = [...new Set(linked.flatMap(([, text]) => [...text.matchAll(/https:\/\/github\.com\/qruto\/nuxt-backend\/(?:blob|tree)\/main\/([\w./@-]*[\w/])/g)].map(([, path]) => path!)))]

  it('finds them in the prose, the policy files and the generated reference', () => {
    expect(pages).toEqual(expect.arrayContaining(['/docs/build/ui/accessibility', '/docs/reference/components#the-component-contract']))
    expect(files).toEqual(expect.arrayContaining(['STABILITY.md', 'templates/starter']))
    expect(files.some(file => file.startsWith('src/')), 'the API reference links its sources').toBe(true)
  })

  it('every docs-site link lands on a page of website/content, at a heading it has', () => {
    expect(pages.flatMap(target => pageMisses(target) ?? [])).toEqual([])
  })

  it('every link to a file on main names one this checkout would commit', () => {
    expect(files.filter(path => !onMain(path))).toEqual([])
  })

  it('reads build output and ignored files as not on main', () => {
    expect(onMain('src/module.ts')).toBe(true)
    expect(onMain('templates/starter')).toBe(true)
    expect(onMain('dist/module.mjs')).toBe(false)
    expect(onMain('node_modules')).toBe(false)
  })
})

describe('templates', () => {
  // Every `create nuxt` path the docs hand out is an app in this repository,
  // and so is the StackBlitz template the preview workflow publishes: a moved
  // or renamed template is otherwise a 404 at a user's first command.
  const buildOutput = (path: string) => /\/(?:node_modules|\.nuxt|\.output)(?:\/|$)/.test(path)
  const sources = [...prose, at('CONTRIBUTING.md'), ...walk('templates', ['.md'], buildOutput), ...walk('examples', ['.md'], buildOutput)]
  const paths = [...new Set(sources.flatMap(file => [...read(file).matchAll(/gh:qruto\/nuxt-backend\/([\w./-]*\w)/g)].map(m => m[1]!)))]

  it('reads the create commands', () => {
    expect(paths).toContain('templates/starter')
  })

  it.each(paths)('`gh:qruto/nuxt-backend/%s` is an app in the repository', (path) => {
    expect(existsSync(at(`${path}/package.json`)), `no app at ${path}`).toBe(true)
  })

  it('the pkg.pr.new StackBlitz template is an app in the repository', () => {
    const template = read('.github/workflows/preview.yml').match(/--template '\.\/([^']+)'/)?.[1]
    expect(template).toBeTruthy()
    expect(existsSync(at(`${template}/package.json`)), `preview.yml publishes ${template}`).toBe(true)
  })
})

describe('DevTools panel', () => {
  // The panel's tabs, read as text from its nav (this project imports
  // nothing from the app): the DevTools docs page describes each one, and
  // the homepage drawing of the panel lists the same ones. A page ahead of
  // the code (`status: changing`, website/shared/planned.ts) describes the
  // panel its unit leaves, so it has a section for each tab that stays.
  const labels = [...read('devtools-client-app/app/nav.ts').matchAll(/label: '([^']+)'/g)].map(m => m[1]!)
  const file = contentFile('/docs/develop/devtools')
  const page = read(file)
  const described = aheadOfCode(file) ? labels.filter(label => page.includes(`\n## ${label}\n`)) : labels

  it('reads the tabs', () => {
    expect(labels).toContain('Overview')
    expect(labels.length).toBeGreaterThan(4)
    expect(described.length).toBeGreaterThan(4)
  })

  it.each(described)('`%s` has a section on the DevTools page', (label) => {
    expect(page).toContain(`\n## ${label}\n`)
  })

  it('lists them in the order of the panel', () => {
    expect(described.map(label => page.indexOf(`\n## ${label}\n`))).toEqual(described.map(label => page.indexOf(`\n## ${label}\n`)).sort((a, b) => a - b))
  })
})

describe('hand-written pages', () => {
  it('exist', () => {
    expect(handWritten.length).toBeGreaterThan(40)
  })
})

describe('the monitoring pages', () => {
  // The facts the monitoring page and the DevTools tab state, each read
  // from the constant that holds it.
  const page = read(contentFile('/docs/ship/operate/monitoring'))
  const devtools = read(contentFile('/docs/develop/devtools'))
  const seconds = (ms: number) => `${['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'][ms / 1000]} seconds`

  it('names every tag a report carries, in its table', () => {
    for (const tag of Object.values(MONITORING_TAGS)) expect(page, tag).toMatch(new RegExp(`^\\| \`${tag.replace('.', '\\.')}\` \\|`, 'm'))
  })

  it('names both health routes, and the maintenance cron\'s monitor and schedule', () => {
    expect(page).toContain(`\`GET ${HEALTH_ROUTE}\``)
    expect(page).toContain(`\`${DEFAULT_HEALTH_PATH}\``)
    expect(page).toContain(`the monitor \`${monitorSlug(MAINTENANCE_JOB)}\``)
    expect(MAINTENANCE_INTERVAL_MS).toBe(60 * 60 * 1000)
    expect(page).toContain('its hourly pass')
  })

  it('states how long a report may take, and the rate the package\'s config traces at', () => {
    expect(page).toContain(`within ${seconds(REPORT_TIMEOUT_MS)}`)
    for (const file of ['src/runtime/monitoring/sdk/sentry.client.config.ts', 'src/runtime/monitoring/sdk/sentry.server.config.ts']) {
      expect(read(file), file).toContain('tracesSampleRate: tracesSampleRate(import.meta.dev),')
    }
    expect([tracesSampleRate(true), tracesSampleRate(false)]).toEqual([1, 0.1])
    expect(page).toContain('traces at every request in dev and one in ten in production')
  })

  it('states what the preset sends as log lines, and what replay records', () => {
    expect(LOG_LEVELS).toEqual(['warn', 'error'])
    expect(page).toContain('`console.warn` and `console.error` as log lines')
    expect(REPLAY.sampling).toEqual({ replaysSessionSampleRate: 0, replaysOnErrorSampleRate: 1 })
    expect(REPLAY.privacy).toEqual({ maskAllText: true, maskAllInputs: true, blockAllMedia: true })
    expect(page).toContain('sends nothing until an error. Then it sends the minute before the error and records the rest of that visit, until 15 idle minutes or an hour end it')
  })

  it('states each alert\'s threshold, its tag and its cron, and how long costs are kept', () => {
    const words: Record<number, string> = { 2: 'twice', 7: 'seven' }
    expect(page).toContain(`the hourly \`${ALERTS_JOB}\` cron`)
    expect(page).toContain(`\`${ALERT_TAG}\``)
    expect(EMAIL_QUOTA_THRESHOLDS).toEqual([0.8, 1])
    expect(page).toContain('once 80% of it is used, and again once it is used up')
    expect(page).toContain(`passes ${words[AI_SPEND_FACTOR]} the daily average of the ${words[AI_SPEND_BASELINE_DAYS]} days before, and $${AI_SPEND_FLOOR_USD}`)
    expect(page).toContain(`${AI_COST_RETENTION_MS / 86_400_000} days`)
  })

  it('states how many entries the local error log keeps, and how often the DevTools tab reads it', () => {
    expect(devtools).toContain(`the last ${LOCAL_LOG_LIMIT} are kept, and **Clear** forgets them`)
    const poll = Number(read('devtools-client-app/app/components/panel/Monitoring.vue').match(/const POLL_MS = (\d+)/)?.[1])
    expect(devtools).toContain(`every ${seconds(poll)} while it is open`)
  })
})

describe('the ecosystem page', () => {
  // Each table row names one package and where it stands. The manifest is the
  // truth for what ships: a component added without its row, or a row that
  // claims a package the manifest lacks, fails here.
  const page = read(contentFile('/docs/reference/ecosystem'))
  const STATUSES = ['Shipped', 'Optional peer', 'Bundled', 'Supported', 'Planned', 'Recipe', 'Not planned']
  const rows = [...page.matchAll(/^\| `((?:@[\w.-]+\/)?[\w.-]+)` \| ([^|]+?) \|/gm)].map(([, name, status]) => ({ name: name!, status: status!.trim() }))
  const statusOf = (name: string) => rows.find(row => row.name === name)?.status
  const pkg = JSON.parse(read('package.json')) as { dependencies: Record<string, string>, peerDependencies: Record<string, string>, peerDependenciesMeta: Record<string, { optional?: boolean }> }
  const declared = new Set([...Object.keys(pkg.dependencies), ...Object.keys(pkg.peerDependencies)])
  const moduleSource = read('src/module.ts')
  const moduleDependencies = [...moduleSource.slice(moduleSource.indexOf('moduleDependencies:'), moduleSource.indexOf('async setup('))
    .matchAll(/^ {6,}'((?:@[\w.-]+\/)?[\w.-]+)': \{/gm)].map(([, name]) => name!)

  it('reads the rows and the module dependencies', () => {
    expect(rows.length).toBeGreaterThan(30)
    expect(moduleDependencies).toEqual(expect.arrayContaining(['nuxt-convex-module']))
  })

  it('uses only the legend\'s statuses, one row per package', () => {
    for (const { name, status } of rows) expect(STATUSES, `${name}: ${status}`).toContain(status)
    expect(new Set(rows.map(row => row.name)).size).toBe(rows.length)
  })

  it('marks every component and module this package installs as shipped', () => {
    const installed = [...Object.keys(pkg.dependencies).filter(name => name.startsWith('@convex-dev/')), ...moduleDependencies]
    for (const name of installed) expect(statusOf(name), name).toBe('Shipped')
  })

  it('ships only what the manifest declares', () => {
    for (const { name } of rows.filter(row => row.status === 'Shipped')) {
      expect(declared.has(name) || moduleDependencies.includes(name), `${name} is marked shipped but not declared`).toBe(true)
      expect(pkg.peerDependenciesMeta[name]?.optional, `${name} is an optional peer, which the app installs itself`).not.toBe(true)
    }
  })

  it('calls an optional peer what the manifest calls it', () => {
    const optional = Object.keys(pkg.peerDependenciesMeta).filter(name => pkg.peerDependenciesMeta[name]!.optional)
    for (const { name } of rows.filter(row => row.status === 'Optional peer')) expect(optional, name).toContain(name)
    expect(rows.filter(row => row.status === 'Optional peer').map(row => row.name)).toEqual(expect.arrayContaining(['ai', '@convex-dev/crons']))
  })

  it('bundles only what arrives through a shipped package', () => {
    for (const { name } of rows.filter(row => row.status === 'Bundled')) {
      expect(declared.has(name), `${name} is declared, so it is shipped`).toBe(false)
      expect(existsSync(at(`node_modules/${name}/package.json`)), `${name} is not installed`).toBe(true)
    }
  })

  it('declares nothing it calls supported, planned, a recipe or left out', () => {
    for (const { name, status } of rows.filter(row => !['Shipped', 'Optional peer', 'Bundled'].includes(row.status))) {
      expect(declared.has(name), `${name} is ${status} but the manifest declares it`).toBe(false)
    }
  })
})
