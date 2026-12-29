import { readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { headingAnchor } from '../../scripts/agent-guidance.mjs'
import { sentenceCase, styled, styledFiles, wordy } from '../../scripts/docs-style.mjs'
import { LABELS } from '#hub/labels'
import { aheadOfCode, at, contentFile, contentRoute, frontmatter, GENERATED_REFERENCE, read, readModuleSources, walk, withoutOldNames } from './helpers'

// The page contract: what every docs page owes a reader whatever it covers —
// the house style, a kind, a stability chip where the surface is experimental,
// a sidebar that stays short, slugs that read as words, and only API names
// that exist. A page ahead of the code (`status: planned` or `changing`)
// owes the same, except what holds it to the code: the names it uses arrive
// with its unit.

const DOCS = 'website/content/docs'
const pages = walk(DOCS, ['.md']).map(file => file.slice(file.indexOf(DOCS)))
const handWritten = pages.filter(file => !`${file}/`.includes(GENERATED_REFERENCE))
/** The hand-written pages true to the code: a planned or changing page names what does not exist yet. */
const built = handWritten.filter(file => !aheadOfCode(file))

describe('house style', () => {
  it.each(styledFiles())('%s is in sentence case (pnpm docs:style)', (file) => {
    const text = read(file)
    expect(styled(file, text), `run pnpm docs:style`).toBe(text)
    expect(text, 'a NUL byte: a placeholder the restyle never restored').not.toContain('\0')
  })

  it.each(handWritten)('%s can be read a piece at a time: sentences, paragraphs and samples within the limits (pnpm docs:style)', (file) => {
    expect(wordy(file, read(file))).toEqual([])
  })

  it('measures the prose and the samples, not the code spans, the links, the tables or what is generated', () => {
    const page = (...body: string[]) => ['---', 'title: A page', '---', ...body].join('\n')
    const words = (count: number) => `${'word '.repeat(count - 1)}end.`
    const fence = (lines: number) => ['```ts', ...Array.from({ length: lines }, () => 'x()'), '```']
    expect(wordy('a.md', page(words(30), `One [link](/docs/a-long-route) and \`a very quick span\`.`, `| ${words(40)} |`))).toEqual([])
    expect(wordy('a.md', page(words(31)))).toEqual(['4: a sentence of 31 words'])
    expect(wordy('a.md', page('One. '.repeat(6).trim(), `- ${'One. '.repeat(6).trim()}`))).toEqual(['4: a paragraph of 6 sentences'])
    expect(wordy('a.md', page('It is very fast, and the law says "simple means".'))).toEqual(['4: "very"'])
    expect(wordy('a.md', page(...fence(35), ...fence(36)))).toEqual(['41: a sample of 36 lines'])
    expect(wordy('a.md', page('```ts', 'x()', '````', words(31)))).toEqual(['7: a sentence of 31 words'])
    expect(wordy('a.md', page('````md', '```', words(31)))).toEqual(['4: a sample that never closes'])
    expect(wordy('a.md', page('<!-- generated:x (y) -->', words(31), ...fence(36), '<!-- /generated:x -->'))).toEqual([])
  })

  it('restores a code span inside a quote', () => {
    expect(sentenceCase('Convex says "add `convex` to Your Dependencies"')).toBe('Convex says "add `convex` to Your Dependencies"')
    expect(sentenceCase('The `dev` Script Stops')).toBe('The `dev` script stops')
  })
})

describe('callouts', () => {
  const CALLOUT = /^(:{2,})(?:note|tip|warning|caution)[^\n]*\n([\s\S]*?)^\1[ \t]*$/gm
  /** A line of plain text: no list item, table row, quote, heading, fence or component. */
  const isProse = (line = '') => line !== '' && !/^\s*(?:[-*] |[|>#]|\d+\.|```|:{2,}|---)/.test(line)

  it.each(handWritten)('%s keeps each callout\'s text in one paragraph, since the callout runs two together', (file) => {
    const joined = [...read(file).matchAll(CALLOUT)].flatMap(([, , body]) => {
      const lines = body!.replace(/^```[\s\S]+?^```/gm, '```').split('\n')
      return lines.filter((line, index) => line === '' && isProse(lines[index - 1]) && isProse(lines[index + 1])).map((_, index) => `${index}: ${body!.slice(0, 60)}`)
    })
    expect(joined).toEqual([])
  })
})

describe('blocks', () => {
  /** The fence a line leaves open: a sample ends at its own character, as many times or more, alone on the line. */
  const fenceAfter = (line: string, fence: string) => {
    const text = line.trim()
    const [marks = ''] = /^(?:`{3,}|~{3,})/.exec(text) ?? []
    const info = text.slice(marks.length)
    if (!fence) return marks.startsWith('`') && info.includes('`') ? '' : marks
    return marks.startsWith(fence) && !info ? '' : fence
  }

  /** The blocks (`::demo-credits`, `:::card`) a page opens and never closes, by line. */
  const unclosed = (page: string) => {
    const open: { line: number, colons: string, name: string }[] = []
    let fence = ''
    for (const [index, text] of page.split('\n').entries()) {
      const sample = fence
      fence = fenceAfter(text, fence)
      if (sample || fence) continue
      const [, colons, name] = /^\s*(:{2,})(?:([a-z][\w-]*)|\s*$)/.exec(text) ?? []
      if (colons && name) open.push({ line: index + 1, colons, name })
      else if (colons && open.at(-1)?.colons === colons) open.pop()
    }
    return open.map(({ line, colons, name }) => `${line}: ${colons}${name}`)
  }

  it.each(pages)('%s closes each block it opens, since the page after an open one is not shown', (file) => {
    expect(unclosed(read(file))).toEqual([])
  })

  it('finds an open block, and none in a sample', () => {
    expect(unclosed('::demo-credits\n\n## After')).toEqual(['1: ::demo-credits'])
    expect(unclosed('::card-group\n  :::card{title="A"}\n  Text.\n  :::\n::')).toEqual([])
    expect(unclosed('```md\n::note\n```')).toEqual([])
    expect(unclosed('~~~md\n::note\n~~~')).toEqual([])
  })

  it('ends a sample at its own fence only', () => {
    expect(unclosed('````md\n```\n::note\n````\n\n::demo-credits\n\n## After')).toEqual(['6: ::demo-credits'])
    expect(unclosed('```md\n~~~\n::note\n``` md\n```')).toEqual([])
  })

  it('closes a block only with colons alone on their line', () => {
    expect(unclosed('::demo-credits\n:: text\n\n## After')).toEqual(['1: ::demo-credits'])
    expect(unclosed('::demo-credits\n::  \n\n## After')).toEqual([])
  })
})

describe('kinds', () => {
  const KINDS = ['landing', 'tutorial', 'how-to', 'concept', 'recipe', 'reference']

  it.each(pages)('%s names its kind', (file) => {
    expect(KINDS, file).toContain(frontmatter(read(file)).kind)
  })
})

/**
 * The routes that document STABILITY.md's experimental tier, by the tier
 * entry that makes them so. A page under one of them carries
 * `status: experimental` (the docs show a chip); no other page does. An
 * entry with an `#anchor` is one section of a stable page: the section says
 * it is experimental and links the tier, and the page has no chip.
 */
const EXPERIMENTAL: Record<string, string[]> = {
  '`nuxt-backend/ai`': ['/docs/build/ai'],
  '`useSandboxInbox`': ['/docs/test/sandboxes#read-test-mail-in-the-dev-inbox'],
  '`<Gate quota>`': ['/docs/build/billing/subscriptions/feature-gating#limit-resources-per-plan'],
  '`defineBackend({ presence })`': ['/docs/build/data/read-write/presence'],
  '`BillingUnsupportedError`': ['/docs/build/billing/providers'],
}

/** Stable pages under an experimental one. */
const STABLE = ['/docs/build/billing/providers/polar']

describe('stability chips', () => {
  const stability = read('STABILITY.md')
  const tier = stability.slice(stability.indexOf('## The experimental tier'), stability.indexOf('## Deprecation'))

  it.each(Object.keys(EXPERIMENTAL))('%s is in STABILITY.md\'s experimental tier', (entry) => {
    expect(tier).toContain(entry)
  })

  it.each(built)('%s carries the chip exactly when it documents the experimental tier', (file) => {
    const route = contentRoute(file)
    const experimental = !STABLE.includes(route) && Object.values(EXPERIMENTAL).flat().some(prefix => route === prefix || route.startsWith(`${prefix}/`))
    expect(frontmatter(read(file)).status === 'experimental', route).toBe(experimental)
  })

  it.each(Object.values(EXPERIMENTAL).flat().filter(route => route.includes('#')))('%s says it is experimental, with a link to the tier', (target) => {
    const [route, anchor] = target.split('#') as [string, string]
    const text = read(contentFile(route)).split(/^(?=## )/m).find(section => headingAnchor(section.split('\n')[0]!.replace(/^## /, '')) === anchor)
    expect(text, target).toMatch(/\bexperimental\b/i)
    expect(text, target).toContain('(/docs/operate/releases/stability#the-experimental-tier)')
  })
})

/** The entries of a content folder the sidebar lists: its pages and its groups. */
function entries(dir: string): string[] {
  return readdirSync(at(dir)).filter(name => !name.startsWith('.') && name !== 'index.md'
    && (name.endsWith('.md') || statSync(at(join(dir, name))).isDirectory()))
}

const folders = pages.map(file => file.slice(0, file.lastIndexOf('/')))
const uniqueFolders = [...new Set([DOCS, ...folders])].filter(dir => !`${dir}/`.includes(GENERATED_REFERENCE))

describe('the sidebar', () => {
  it.each(uniqueFolders.filter(dir => dir.split('/').length > 4))('%s, a group, lists seven entries at most', (dir) => {
    expect(entries(dir).length).toBeLessThanOrEqual(7)
  })

  it.each(uniqueFolders)('%s pads its order prefixes to one width', (dir) => {
    // Navigation sorts by the file name as a string: `10.` sorts before `2.`
    // unless every sibling is padded to the same width.
    const widths = new Set(entries(dir).map(name => name.match(/^(\d+)\./)?.[1]?.length).filter(Boolean))
    expect([...widths].length, `${dir}: ${entries(dir).join(', ')}`).toBeLessThanOrEqual(1)
  })

  it.each(pages)('%s has a dot-free route of plain words', (file) => {
    for (const segment of contentRoute(file).split('/').filter(Boolean)) expect(segment, file).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
  })

  // A provider's own page is titled with its name: it sits beside the capability it runs.
  const PROVIDERS = [...['polar', 'stripe', 'dodo', 'creem'].map(name => `/docs/build/billing/providers/${name}`), '/docs/build/email/resend']
  it.each([...pages, ...walk(DOCS, ['.yml']).map(file => file.slice(file.indexOf(DOCS)))].filter(file => !PROVIDERS.includes(contentRoute(file))))('%s names no provider in its navigation title', (file) => {
    // Pages are named for what they do; the provider is named in prose.
    const meta = frontmatter(read(file))
    const title = file.endsWith('.yml') ? read(file).split('\n').find(line => line.startsWith('title:'))?.slice('title:'.length) ?? '' : meta.title ?? ''
    expect(title, file).not.toMatch(/\b(?:Polar|Resend|Stripe|Better Auth)\b/)
  })
})

/**
 * Names the docs may use beyond this package's own registry: Nuxt's, and the
 * Vue generic type parameters the signatures show.
 */
// `NuxtImg` and `NuxtPicture` are @nuxt/image's, which the `backend` image provider serves. `useStorage` is VueUse's.
const NUXT_NAMES = new Set(['NuxtPage', 'NuxtLayout', 'NuxtLink', 'NuxtWelcome', 'ClientOnly', 'NuxtImg', 'NuxtPicture', 'useNuxtApp', 'useHead', 'useRoute', 'useRouter', 'useRuntimeConfig', 'useAppConfig', 'useState', 'useFetch', 'useAsyncData', 'useCookie', 'useRequestEvent', 'useRequestURL', 'useSeoMeta', 'useStorage'])

/**
 * The auth client's workspace hooks (`useAuth().client.useActiveOrganization()`):
 * no auto-import, but the names the backend mock (nuxt-backend/test-utils)
 * fails a workspace read by.
 */
const AUTH_CLIENT_HOOKS = new Set(['useListOrganizations', 'useActiveOrganization', 'useActiveMember'])

/** Pages that name what no longer exists, or what an upstream package exports, on purpose. */
const NAME_EXEMPT = ['/docs/operate/releases/upgrade', '/docs/operate/releases/renames', '/docs/operate/releases/changelog', '/docs/operate/releases/stability', '/docs/reference/ecosystem']

/**
 * A page's text as the name pins read it: the Feature map's generated rows
 * left out, since each repeats another page's description, and that page is
 * held to the code where it is written (or skipped, while ahead of it). So are
 * the old names of a "0.6 | 0.7" table.
 */
const pinnedText = (file: string) => withoutOldNames(read(file)).replace(/<!-- generated:feature-map [\s\S]*?<!-- \/generated:feature-map -->/, '')

/** The members of the `defineBackend` instance under a name that is a label group too. */
const INSTANCE_MEMBERS = new Set(['ai.defineQueue', 'ai.meteredAction'])

describe('API names', () => {
  // The names the module registers (src/module.ts and its src/nuxt/
  // helpers), and those the base module registers under the same Nuxt app.
  const ours = new Set([...readModuleSources().matchAll(/name: '(\w+)'/g)].map(([, name]) => name!))
  const base = new Set([...read('node_modules/nuxt-convex-module/dist/module.mjs').matchAll(/"(use[A-Z]\w*|[A-Z][A-Za-z]+)"/g)].map(([, name]) => name!))
  // The accessibility helpers an app imports from `#backend/a11y`, not auto-imported.
  const a11y = new Set([...read('src/runtime/core/a11y.ts').matchAll(/^export function (use[A-Z]\w*)/gm)].map(([, name]) => name!))
  // The components' own composables, which an app imports from `#backend/headless`.
  const headless = new Set([...read('src/runtime/headless.ts').matchAll(/^export \{([^}]+)\} from/gm)].flatMap(([, names]) => names!.split(',').map(name => name.trim())))
  const known = (name: string) => ours.has(name) || headless.has(name) || base.has(name) || a11y.has(name) || NUXT_NAMES.has(name) || AUTH_CLIENT_HOOKS.has(name)
  // With the commands the 0.2.0 units add (`deploy`, `email sync`, `analyze`, `eject`; `dev --anonymous` is `dev`; `mcp` is built).
  const commands = new Set(['init', 'add', 'open', 'dev', 'doctor', 'env', 'billing', 'access', 'upgrade', 'deploy', 'email', 'analyze', 'eject', 'mcp'])
  const checked = built.filter(file => !NAME_EXEMPT.includes(contentRoute(file)))

  it('reads both registries', () => {
    expect(ours.has('useBilling') && ours.has('AuthForm')).toBe(true)
    expect(base.has('useQuery') && base.has('Authenticated')).toBe(true)
    expect(headless.has('usePricingTable')).toBe(true)
  })

  // Copied as it stands, an example without the import fails in the reader's app.
  it.each(checked)('%s imports each headless composable its examples call', (file) => {
    const missing = [...read(file).matchAll(/^```vue[^\n]*\n([\s\S]*?)^```/gm)].flatMap(([, code]) => {
      const imported = new Set([...code!.matchAll(/import \{([^}]+)\} from '#backend\/headless'/g)].flatMap(([, names]) => names!.split(',').map(name => name.trim())))
      return [...code!.matchAll(/\b(use[A-Z]\w*)\(/g)].map(([, name]) => name!).filter(name => headless.has(name) && !imported.has(name))
    })
    expect(missing).toEqual([])
  })

  it.each(checked)('%s names only composables and components that exist', (file) => {
    const unknown = new Set<string>()
    for (const [, span] of pinnedText(file).matchAll(/`([^`\n]+)`/g)) {
      // `useAdmin<Noun>` is a pattern, not a name.
      for (const [, name] of span!.matchAll(/\b(use[A-Z]\w*)\b(?!<Noun>)/g)) if (!known(name!)) unknown.add(name!)
      const component = span!.match(/^<([A-Z]\w*)[\s/>]/)?.[1]
      if (component && !known(component)) unknown.add(component)
    }
    expect([...unknown]).toEqual([])
  })

  it.each(checked)('%s names only label keys that exist', (file) => {
    // `labels.<group>.<key>` as app config writes it, `backend.<group>.<key>`
    // as an @nuxtjs/i18n message names it: a group, or a key in one.
    const exists = (path: string) => path.split('.').reduce<unknown>((node, key) => (node as Record<string, unknown> | undefined)?.[key], LABELS) !== undefined
    const unknown = new Set<string>()
    for (const [, span] of pinnedText(file).matchAll(/`([^`\n]+)`/g)) {
      for (const [, scope, path] of span!.matchAll(/(?<![\w.$])(labels|backend)\.([a-z]\w*(?:\.\w+)*)(?![\w.(])/g)) {
        // A call (`backend.account.forget()`) is the app's `defineBackend` instance, not a message.
        // `backend.` also starts module options (`backend.pages`): only a label group makes it a
        // message. After a dot it is a path into something else (`components.backend.email`).
        if (scope === 'backend' && !Object.hasOwn(LABELS, path!.split('.')[0]!)) continue
        // A member of the instance whose domain shares a label group's name, as `backend.ai` does.
        if (scope === 'backend' && INSTANCE_MEMBERS.has(path!)) continue
        // `labels.generated.ts` is the file the module writes, not a key.
        if (scope === 'labels' && path!.split('.')[0] === 'generated') continue
        if (!exists(path!)) unknown.add(`${scope}.${path}`)
      }
    }
    expect([...unknown]).toEqual([])
  })

  it.each(checked)('%s names only CLI commands that exist', (file) => {
    const unknown = new Set<string>()
    const text = pinnedText(file)
    // A command line (`npx nuxt-backend doctor`), or a code span that is one (`nuxt-backend dev`).
    const invoked = [...text.matchAll(/\b(?:npx|exec|dlx|bunx)\s+nuxt-backend(?:@[\w.-]+)?\s+([a-z][a-z-]*)/g), ...text.matchAll(/`nuxt-backend ([a-z][a-z-]*)/g)]
    for (const [, command] of invoked) if (!commands.has(command!)) unknown.add(command!)
    expect([...unknown]).toEqual([])
  })
})

/**
 * What each kind's template (the docs IA) asks of a page, reduced to a
 * marker a test can see. A page that lacks its marker is on the ratchet
 * below until it gets one; the 0.2.0 docs pass (D11) empties the list.
 */
const TEMPLATE: Record<string, { marker: string, test: (text: string) => boolean }> = {
  'landing': { marker: 'cards to the pages under it', test: text => text.includes('::card-group') },
  'tutorial': { marker: '::steps', test: text => text.includes('::steps') },
  'how-to': { marker: 'a "Related" section', test: text => /^## Related$/m.test(text) },
  'concept': { marker: 'a "What this means for you" section', test: text => /^## What this means for you$/m.test(text) },
  'recipe': { marker: '::code-tree', test: text => text.includes('::code-tree') },
  'reference': { marker: 'an example or a table', test: text => /^```|^\|.*\|$/m.test(text) },
}

describe('kind templates', () => {
  const missing = handWritten
    .filter((file) => {
      const text = read(file)
      const template = TEMPLATE[frontmatter(text).kind ?? '']
      return template && !template.test(text)
    })
    .map(file => contentRoute(file))
    .sort()

  it('names its template for every kind', () => {
    expect(Object.keys(TEMPLATE).sort()).toEqual(['concept', 'how-to', 'landing', 'recipe', 'reference', 'tutorial'])
  })

  it('only shrinks the list of pages still missing their template\'s marker', () => {
    // Remove a page from KIND_TEMPLATE_RATCHET once it has the marker.
    expect(missing).toEqual([...KIND_TEMPLATE_RATCHET].sort())
  })
})

/** Pages still owing their kind's template marker. The 0.2.0 docs pass (D11) empties it. */
const KIND_TEMPLATE_RATCHET: string[] = [
  '/docs/operate/releases/upgrade',
  '/docs/operate/releases/changelog',
]

// The page every test above leans on exists.
it('finds the docs', () => {
  expect(contentFile('/docs/start')).toContain('website/content/docs')
})
