import { globSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseSync } from 'oxc-parser'
import { describe, expect, it } from 'vitest'
import manifest from '../../src/convex/api.manifest.json'

// An app on 0.7 has `defineBackend({ ai, account, … })` in backend/backend.ts,
// and its functions deploy as `backend:<name>`. What the package tells a
// person (a message, a finding, a doc comment the API reference prints) must
// name those, never a 0.6 helper, file or function path: the app has none of
// them. The internal functions keep their names; only text is read here.

const root = join(import.meta.dirname, '../..')

/** What 0.6's scaffold had a file for: `backend/email.ts`, `setupEmail`, `email:syncEmail`. */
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
]

/** The old names in a text. */
function oldNames(text: string): string[] {
  return OLD.flatMap(pattern => text.match(pattern) ?? []).filter(name => !componentFunctions.has(name))
}

/** What a source file says: its strings and its doc comments, code and plain comments left out. */
function saidIn(file: string, source: string): string[] {
  if (file.endsWith('.json')) return [source]
  if (file.endsWith('.vue')) {
    const scripts = [...source.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)].map(match => match[1]!)
    return [...scripts.flatMap(script => saidIn('script.ts', script)), source.replace(/<script[^>]*>[\s\S]*?<\/script>/g, '')]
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

/** Where a 0.6 name belongs: what moves an app off it. */
const ABOUT_0_6 = [
  /^src\/guidance\/renames\//,
  /^src\/cli\/upgrade\//,
  // Finds the 0.6 files an app still has, by name.
  /^src\/layout\.ts$/,
  // Reads which helpers an app imports: `setupBilling` is still exported.
  /^src\/convex-config\.ts$/,
  // The first form of each name, which the single-domain component tests read.
  /^src\/convex\/core\/function-names\.ts$/,
]

/**
 * Files that still name 0.6, each with how many it may: lower a number as
 * you fix a file, and take the line out at none. Add none.
 */
const REMAINING: Readonly<Record<string, number>> = {
  'src/runtime/billing/composables/use-admin-referrals.ts': 4,
  'src/runtime/billing/composables/use-billing.ts': 6,
  'src/runtime/billing/composables/use-gifts.ts': 1,
  'src/runtime/billing/composables/use-pricing.ts': 2,
  'src/runtime/billing/composables/use-referral-invite.ts': 1,
  'src/runtime/billing/composables/use-referrals.ts': 3,
  'src/runtime/billing/composables/use-revenue.ts': 1,
  'src/runtime/billing/composables/use-withdrawal.ts': 1,
  'src/runtime/billing/components/withdrawal-button.ts': 1,
  'src/runtime/billing/components/CancelFlow.vue': 1,
  'src/runtime/billing/components/WithdrawalButton.vue': 1,
  'src/convex/billing/activity.ts': 3,
  'src/convex/billing/adapter.ts': 1,
  'src/convex/billing/catalog-keys.ts': 1,
  'src/convex/billing/checkout.ts': 2,
  'src/convex/billing/context.ts': 8,
  'src/convex/billing/credits.ts': 2,
  'src/convex/billing/customers.ts': 1,
  'src/convex/billing/discounts.ts': 1,
  'src/convex/billing/erasure.ts': 1,
  'src/convex/billing/free-plan.ts': 5,
  'src/convex/billing/functions.ts': 1,
  'src/convex/billing/gifts.ts': 1,
  'src/convex/billing/index.ts': 5,
  'src/convex/billing/launch.ts': 1,
  'src/convex/billing/ledger-events.ts': 1,
  'src/convex/billing/ledger-gifts.ts': 1,
  'src/convex/billing/lifecycle.ts': 5,
  'src/convex/billing/passes.ts': 3,
  'src/convex/billing/pricing.ts': 1,
  'src/convex/billing/purchase.ts': 7,
  'src/convex/billing/referral-orders.ts': 1,
  'src/convex/billing/resync.ts': 1,
  'src/convex/billing/rewards.ts': 3,
  'src/convex/billing/welcome.ts': 1,
  'src/convex/billing/types/base.ts': 1,
  'src/convex/billing/types/lifecycle.ts': 1,
  'src/convex/billing/types/options.ts': 1,
  'src/convex/billing/types/records.ts': 2,
  'src/convex/billing/types/setup.ts': 12,
  'src/convex/billing/types/surface.ts': 15,
  'src/convex/billing/referrals/index.ts': 19,
  'src/convex/billing/referrals/rules.ts': 5,
  'src/cli/billing/doctor.ts': 1,
  'src/cli/billing/reset.ts': 2,
  'src/cli/billing/resync.ts': 1,
}

const found = new Map(globSync('src/**/*.{ts,mjs,vue,json}', { cwd: root })
  .map(file => file.replaceAll('\\', '/'))
  .filter(file => !file.includes('/_generated/') && !ABOUT_0_6.some(path => path.test(file)))
  .map(file => [file, saidIn(file, readFileSync(join(root, file), 'utf8')).flatMap(oldNames)] as const)
  .filter(([, names]) => names.length > 0))

describe('what the package says to a 0.7 app', () => {
  it('reads strings and doc comments, not code', () => {
    const source = '/** Pass `setupEmail` one. */\nimport { setupEmail } from \'./setup\'\n// setupEmail here\nexport const hint = `see backend/email.ts`\nsetupEmail(\'npx convex run account:eraseAccountData\', \'email:inbox\')\n'
    expect(saidIn('x.ts', source).flatMap(oldNames)).toEqual(['setupEmail', 'account:eraseAccountData', 'backend/email.ts'].sort((left, right) => source.indexOf(left) - source.indexOf(right)))
    expect(saidIn('x.vue', `<script setup lang="ts">\n/** \`api.billing.getCredits\` */\n</script>\n<template>paths.generated.ts</template>`).flatMap(oldNames)).toEqual(['api.billing.getCredits', 'paths.generated'])
    expect(oldNames('nuxt-backend/email, src/convex/components/backend/email.ts, backend:syncEmail, access:staleInvites')).toEqual([])
  })

  it('names no 0.6 helper, file or function path', () => {
    const over = [...found].filter(([file, names]) => names.length > (REMAINING[file] ?? 0)).map(([file, names]) => `${file}: ${[...new Set(names)].join(', ')} (${names.length})`)
    expect(over, 'name the key of `defineBackend`, backend/backend.ts or `backend:<name>` instead').toEqual([])
  })

  it('keeps no exception for a file that needs none', () => {
    expect(Object.keys(REMAINING).filter(file => !found.has(file))).toEqual([])
  })
})
