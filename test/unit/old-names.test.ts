import { globSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseSync } from 'oxc-parser'
import { parse } from 'vue/compiler-sfc'
import { describe, expect, it } from 'vitest'
import manifest from '../../src/convex/api.manifest.json'

// An app has `defineBackend({ ai, account, … })` in backend/backend.ts,
// and its functions deploy as `backend:<name>`. What the package tells a
// person (a message, a finding, a doc comment the API reference prints) must
// name those, never a helper, file or function path of the wiring they
// replaced (a file and a `setupX` per domain): the app has none of
// them. The internal functions keep their names; only text is read here.

const root = join(import.meta.dirname, '../..')

/** What had a file and a setup of its own: `backend/email.ts`, `setupEmail`, `email:syncEmail`. */
const MODULES = ['access', 'account', 'admin', 'ai', 'audit', 'auth', 'billing', 'email', 'flags', 'functions', 'notifications', 'rateLimiter', 'referrals', 'storage', 'waitlist', 'webhooks', 'workflows'].join('|')

/** The component's own functions, which are still called by module: `convex run --component backend email:inbox`. */
const componentFunctions = new Set(globSync('src/convex/components/backend/*.ts', { cwd: root }).flatMap((file) => {
  const module = file.replaceAll('\\', '/').split('/').at(-1)!.slice(0, -3)
  return [...readFileSync(join(root, file), 'utf8').matchAll(/^export const (\w+) = /gm)].map(([, name]) => `${module}:${name}`)
}))
const packaged = manifest.functions.map(entry => entry.name).join('|')

const OLD = [
  new RegExp(`\\bsetup(?:${MODULES.split('|').map(name => name[0]!.toUpperCase() + name.slice(1)).join('|')})\\b`, 'g'),
  /\b(?:registerBackendRoutes|createFunctions|defineBackendAuthConfig)\b/g,
  /\b(?:paths|brand|labels)\.generated\b/g,
  new RegExp(`(?<![\\w/])backend/(?:${MODULES})\\.ts\\b`, 'g'),
  new RegExp(`\\b(?:${MODULES}):(?:${packaged})\\b`, 'g'),
  new RegExp(`\\b(?:api|internal)\\.(?:${MODULES})\\.(?:${packaged})\\b`, 'g'),
  // What a `setupX` returned, for an app to re-export: `email.api`. Not `auth.api`, which is Better Auth's own.
  new RegExp(`(?<![\\w.])(?!auth\\b)(?:${MODULES})\\.api\\b`, 'g'),
]

/** The old names in a text. */
function oldNames(text: string): string[] {
  return OLD.flatMap(pattern => text.match(pattern) ?? []).filter(name => !componentFunctions.has(name))
}

/** What a source file says: its strings and its doc comments, code and plain comments left out. */
function saidIn(file: string, source: string): string[] {
  if (file.endsWith('.json')) return [source]
  if (file.endsWith('.vue')) {
    const { script, scriptSetup, template, styles } = parse(source, { filename: file }).descriptor
    // A style can say something too: `content: "…"`.
    return [...[script, scriptSetup].flatMap(block => block ? saidIn('script.ts', block.content) : []), template?.content ?? '', ...styles.map(style => style.content)]
  }
  const { program, comments } = parseSync(file, source)
  const said = comments.filter(comment => comment.type === 'Block' && comment.value.startsWith('*')).map(comment => comment.value)
  const walk = (node: unknown): void => {
    if (!node || typeof node !== 'object') return
    if (Array.isArray(node)) return node.forEach(walk)
    const { type, value } = node as { type?: string, value?: unknown }
    if (type === 'Literal' && typeof value === 'string') said.push(value)
    if (type === 'TemplateElement') said.push((value as { raw: string }).raw)
    Object.values(node).forEach(walk)
  }
  walk(program)
  return said
}

/** Where an old name belongs. */
const EXEMPT = [
  // The first form of each name, which the single-domain component tests read.
  /^src\/convex\/core\/function-names\.ts$/,
]

/**
 * Files that still say an old name, each with how many it may: lower a number as
 * you fix a file, and take the line out at none. Add none.
 */
const REMAINING: Readonly<Record<string, number>> = {}

const found = new Map(globSync(['src/**/*.{ts,mjs,vue,json}', 'devtools-client-app/app/**/*.{ts,vue}'], { cwd: root })
  .map(file => file.replaceAll('\\', '/'))
  .filter(file => !file.includes('/_generated/') && !EXEMPT.some(path => path.test(file)))
  .map(file => [file, saidIn(file, readFileSync(join(root, file), 'utf8')).flatMap(oldNames)] as const)
  .filter(([, names]) => names.length > 0))

describe('what the package says to an app', () => {
  it('reads strings and doc comments, not code', () => {
    const source = '/** Pass `setupEmail` one. */\nimport { setupEmail } from \'./setup\'\n// setupEmail here\nexport const hint = `see backend/email.ts`\nsetupEmail(\'npx convex run account:runErasure\', \'email:inbox\')\n'
    expect(saidIn('x.ts', source).flatMap(oldNames)).toEqual(['setupEmail', 'account:runErasure', 'backend/email.ts'].sort((left, right) => source.indexOf(left) - source.indexOf(right)))
    expect(saidIn('x.vue', `<script setup lang="ts">\n/** \`api.billing.getCredits\` */\n</script>\n<template>paths.generated.ts</template>`).flatMap(oldNames)).toEqual(['api.billing.getCredits', 'paths.generated'])
    expect(oldNames('export const { getAdminCosts } = ai.api, auth.api.getSession, jobs.api')).toEqual(['ai.api'])
    expect(oldNames('nuxt-backend/email, src/convex/components/backend/email.ts, backend:syncEmail, access:staleInvites')).toEqual([])
  })

  it('names no old helper, file or function path', () => {
    const over = [...found].filter(([file, names]) => names.length > (REMAINING[file] ?? 0)).map(([file, names]) => `${file}: ${[...new Set(names)].join(', ')} (${names.length})`)
    expect(over, 'name the key of `defineBackend`, backend/backend.ts or `backend:<name>` instead').toEqual([])
  })

  // The command line and the scripts reach these by name, over `convex run`: no type tells when one is renamed.
  it('asks the component only for functions it has', () => {
    const asked = globSync(['src/**/*.ts', 'scripts/**/*.mjs', 'website/content/docs/**/*.md'], { cwd: root })
      .flatMap(file => [...readFileSync(join(root, file), 'utf8').matchAll(/--component(?:', '| )backend(?:', ['`]| )(\w+:\w*)/g)].map(([, name]) => ({ file, name: name! })))
    expect(asked.length).toBeGreaterThan(10)
    // `signingKeys:${fn}` names the module alone.
    expect(asked.filter(({ name }) => ![...componentFunctions].some(each => name.endsWith(':') ? each.startsWith(name) : each === name))).toEqual([])
  })

  it('keeps no exception for a file that needs none', () => {
    expect(Object.keys(REMAINING).filter(file => !found.has(file))).toEqual([])
  })
})
