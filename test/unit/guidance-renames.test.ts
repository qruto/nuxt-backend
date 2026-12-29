import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { RENAMES, UPGRADE_PAGE, headingAnchor, sectionUrl } from '../../src/guidance/renames'
import { packRenames, type RenameMap, SCOPES, SECTION_TITLES, unpackRenames } from '../../src/guidance/renames/map'
import { LABELS, type LabelTree } from '#hub/labels'
import oldLabelKeys from '../fixtures/upgrade/0.6.0/labels.json'

// The rename map's own shape. test/docs/agent-guidance.test.ts holds it to
// the Upgrade page; this holds every entry to the contract `Rename` states,
// in the project coverage measures.
describe('the rename map', () => {
  it.each(RENAMES.map(entry => [entry.from, entry] as const))('`%s` names its change and its section', (_from, entry) => {
    expect(entry.from.trim()).not.toBe('')
    expect(['renamed', 'reshaped', 'removed']).toContain(entry.change)
    expect(entry.section.trim()).not.toBe('')
    expect(entry.section.startsWith('#')).toBe(false)
    // Only a removal may leave nothing in its place.
    if (entry.change !== 'removed') expect(entry.to).not.toBeNull()
    if (entry.to !== null) expect(entry.to.trim()).not.toBe('')
  })

  it.each(RENAMES.map(entry => [entry.from, entry] as const))('`%s` gives the fields it carries their shape', (_from, entry) => {
    if (entry.release !== undefined) expect(entry.release).toMatch(/^\d+\.\d+\.\d+$/)
    if (entry.scope !== undefined) {
      expect(entry.scope.length).toBeGreaterThan(0)
      // Globs from the app's root.
      for (const glob of entry.scope) expect(/^\.?\//.test(glob), glob).toBe(false)
    }
    if (entry.match !== undefined) expect(() => new RegExp(entry.match!)).not.toThrow()
    // A mechanical edit has a name to write, and a pattern and files to find the old one in.
    if (entry.auto) {
      expect(entry.to).not.toBeNull()
      expect(entry.match).toBeDefined()
      expect(entry.scope).toBeDefined()
    }
  })

  // A reader writes `to` in place of each match, so a mechanical edit's
  // `to` is what replaces the matched text and no more: a function's name
  // alone, since a call's arguments stay where the app wrote them, and a
  // row says in its note when they change.
  it.each(RENAMES.filter(entry => entry.auto).map(entry => [entry.from, entry] as const))('`%s` writes no call where it is made for you', (_from, entry) => {
    expect(entry.to).not.toMatch(/\(/)
    if (entry.kind === 'composable' || entry.kind === 'export') expect(entry.to).toMatch(/^[A-Z_$][\w$]*$/i)
  })

  // A pattern that finds less than the whole old name writes `to` into the
  // rest of it: `npx nuxt-backend status` became `npx npx nuxt-backend doctor`.
  it.each(RENAMES.filter(entry => entry.auto).map(entry => [entry.from, entry] as const))('`%s`, where it is made for you, becomes the new name and nothing else', (_from, entry) => {
    const name = entry.from.replace(/\(.*\)$/, '')
    const [before, after] = entry.kind === 'import' ? [`from '${name}'`, `from '${entry.to}'`] : [name, entry.to]
    expect(before.replace(new RegExp(entry.match!, 'g'), found => found.includes(entry.from) ? found.replaceAll(entry.from, entry.to!) : entry.to!)).toBe(after)
  })

  it('keeps one entry per old name in a section, and one per new path for an import path that splits', () => {
    const keys = RENAMES.map(entry => `${entry.section}\n${entry.from}${entry.kind === 'import' ? `\n${entry.to}` : ''}`)
    expect(new Set(keys).size).toBe(keys.length)
  })

  it('gives every section an anchor of its own', () => {
    const sections = [...new Set(RENAMES.map(entry => entry.section))]
    const anchors = sections.map(headingAnchor)
    expect(anchors.every(anchor => /^[\p{Ll}\p{N}_-]+$/u.test(anchor))).toBe(true)
    expect(new Set(anchors).size).toBe(sections.length)
  })

  it('keeps an underscore, as the site writes the anchor of a heading that names a variable', () => {
    expect(headingAnchor('The site URL variable is `NUXT_PUBLIC_BACKEND_SITE_URL`')).toBe('the-site-url-variable-is-nuxt_public_backend_site_url')
  })

  it('links a section on the Upgrade page', () => {
    expect(sectionUrl('A composable falls back when the app lacks its backend file'))
      .toBe(`${UPGRADE_PAGE}#a-composable-falls-back-when-the-app-lacks-its-backend-file`)
    expect(sectionUrl('`billing sync` prices every product in the organization\'s currency'))
      .toBe(`${UPGRADE_PAGE}#billing-sync-prices-every-product-in-the-organizations-currency`)
  })
})

// renames.json states each section and each shared scope once. What an entry
// names has to be in the file, since a reader has nothing else.
describe('the shipped rename map', () => {
  const shipped = JSON.parse(readFileSync('skills/nuxt-backend/references/renames.json', 'utf8')) as RenameMap
  const full = RENAMES.map(entry => ({ ...entry, url: sectionUrl(entry.section) }))

  it('holds every entry, whole once its keys are read', () => {
    expect(unpackRenames(shipped)).toEqual(full)
  })

  it('names a section and a scope the file has, and leaves a glob as it is', () => {
    for (const entry of shipped.renames) {
      expect(Object.keys(shipped.sections), entry.from).toContain(entry.section)
      for (const item of entry.scope ?? []) expect(item in shipped.scopes || /[./*]/.test(item), `${entry.from}: ${item}`).toBe(true)
    }
    for (const name of Object.keys(shipped.scopes)) expect(name).toMatch(/^[a-z]+$/)
  })

  it('states a section and a scope once, and none that no entry names', () => {
    const named = new Set(shipped.renames.flatMap(entry => [entry.section, ...entry.scope ?? []]))
    expect([...Object.keys(shipped.sections), ...Object.keys(shipped.scopes)].filter(key => !named.has(key))).toEqual([])
    for (const entry of shipped.renames) expect(entry).not.toHaveProperty('url')
  })

  it('keeps one entry, section and scope per line', () => {
    const lines = readFileSync('skills/nuxt-backend/references/renames.json', 'utf8').split('\n').map(line => line.trim().replace(/,$/, ''))
    for (const entry of shipped.renames) expect(lines).toContain(JSON.stringify(entry))
    for (const [key, value] of Object.entries({ ...shipped.sections, ...shipped.scopes })) expect(lines).toContain(`${JSON.stringify(key)}: ${JSON.stringify(value)}`)
  })

  it('gives every section a key of its own', () => {
    expect(new Set(Object.values(SECTION_TITLES)).size).toBe(Object.keys(SECTION_TITLES).length)
    expect(Object.keys(SECTION_TITLES)).toContain('billing-pipeline')
  })

  it('names a run of globs wherever it stands in a scope, and refuses a section it does not know', () => {
    const entry = { ...RENAMES[0]!, scope: ['nuxt.config.ts', ...SCOPES.app!, ...SCOPES.backend!, 'backend/**/*.ts'] }
    const packed = packRenames([entry])
    expect(packed.renames[0]!.scope).toEqual(['nuxt.config.ts', 'app', 'backend', 'backend/**/*.ts'])
    expect(unpackRenames(packed)).toEqual([{ ...entry, url: sectionUrl(entry.section) }])
    expect(() => packRenames([{ ...entry, section: 'No such section' }])).toThrow('No such section')
  })
})

// What each field rename of the client finds in an app, and what it leaves:
// every shape the old name is read in (off the call, destructured, off a
// variable in the script or the template, and as a slot prop where a
// component spreads the composable into a slot), and nothing of another
// object's member of the same name.
describe('the client field renames', () => {
  const sfc = (script: string, template: string) => `<script setup lang="ts">\n${script}\n</script>\n\n<template>\n  ${template}\n</template>\n`
  const SHAPES: Record<string, { finds: string[], skips: string[] }> = {
    'useAuth().isReady': {
      finds: [
        'const ready = useAuth().isReady',
        sfc('const { isReady, user } = useAuth()', '<p v-if="isReady">{{ user }}</p>'),
        sfc('const auth = useAuth()\nconst strips = useQuery(api.strips.list, () => (auth.isReady.value ? {} : \'skip\'))', '<p />'),
        sfc('const auth = useAuth()', '<p v-if="auth.isReady.value">Hi</p>'),
      ],
      skips: [
        sfc('const { isReady } = useBilling()', '<p v-if="isReady" />'),
        sfc('const auth = useAuth()\nconst billing = useBilling()', '<p v-if="billing.isReady.value && auth.isSignedIn.value" />'),
      ],
    },
    'setupBilling({ rateLimiter })': {
      finds: [
        'export const billing = setupBilling(components, {\n  catalog,\n  audit: () => {},\n  rateLimiter,\n})',
        'setupBilling(components, { catalog, email, audit, rateLimiter })',
      ],
      skips: ['export const billing = setupBilling(components, {\n  catalog,\n})\nexport const email = setupEmail(components, { rateLimiter })'],
    },
    // 0.6 gave each call its own list of administrators.
    'adminRoles': {
      finds: [
        'export const email = setupEmail(components, { adminRoles: [\'support\'] })',
        'setupAdmin(components, {\n  createAuth,\n  adminUserIds: [\'user_1\'],\n})',
        'export const backend = defineBackend({ ...config, email: { adminRoles } })',
        'export const backend = defineBackend({ ...config, auth: { admin: { adminRoles } } })',
      ],
      // Where 0.7 has them: nothing is left to move.
      skips: ['export const backend = defineBackend({\n  ...config,\n  admin: { adminRoles: [\'support\'], adminUserIds: [\'user_1\'] },\n})'],
    },
    'setupEmail({ events })': {
      finds: [
        'setupEmail(components, {\n  events: {\n    \'email.bounced\': async (ctx, event) => {},\n  },\n})',
        'setupEmail(components, { events: { "inbox.email.received": async (ctx, event) => {} } })',
      ],
      skips: ['hooks: { \'email:event\': async (ctx, event) => {} }', 'if (event.type === \'email.bounced\') return'],
    },
    'useContactForm().signedIn': {
      finds: [
        sfc('const { signedIn } = useContactForm()', '<p v-if="!signedIn" />'),
        sfc('const form = useContactForm()', '<label v-if="!form.signedIn.value">Email</label>'),
        sfc('', '<ContactForm><template #fields="{ signedIn, name }"><input v-if="!signedIn.value" v-model="name.value"></template></ContactForm>'),
        sfc('', '<ContactForm v-slot:fields="form"><input v-if="!form.signedIn.value"></ContactForm>'),
      ],
      skips: [
        sfc('const form = useReportForm()', '<p v-if="form.signedIn.value" />'),
        sfc('', '<Gate signed-in><p /></Gate>'),
      ],
    },
    'useReportForm().signedIn': {
      finds: [sfc('const report = useReportForm(() => ({ kind: \'strip\', id }))', '<p v-if="!report.signedIn.value" />')],
      skips: [sfc('const form = useContactForm()', '<p v-if="form.signedIn.value" />')],
    },
    // An experiment always declared `variants`, so the match reads that key
    // alone: `goal` and `discounts` are words the billing catalog uses too.
    'FlagDefinition.variants': {
      finds: [
        'import { defineFlags } from \'nuxt-backend/access\'\n\nexport const flags = defineFlags({\n  pricing: { default: false, variants: [\'control\', \'annual\'] },\n})',
        'export const flags = defineFlags({\n  pricing: {\n    default: false,\n    variants  :  [\n      \'control\',\n    ],\n  },\n})',
      ],
      skips: [
        'export const flags = defineFlags({\n  beta: { default: false, description: \'The new editor\' },\n})',
        'export const catalog = defineCatalog({\n  pro: { goal: \'upgrade\', discounts: { yearly: \'SAVE20\' } },\n})',
        'const variants = [\'a\', \'b\']',
      ],
    },
    'useWaitlist().signedIn': {
      finds: [
        sfc('const { signedIn, join } = useWaitlist()', '<p v-if="signedIn.value" />'),
        sfc('', '<WaitlistForm><template #status="{ signedIn }"><p v-if="signedIn.value" /></template></WaitlistForm>'),
        sfc('', '<WaitlistForm v-slot:join="steps"><p v-if="steps.signedIn.value" /></WaitlistForm>'),
      ],
      skips: [sfc('const form = useContactForm()', '<p v-if="form.signedIn.value" />')],
    },
    'useRoomPresence().ready': {
      finds: [
        sfc('const { others, ready } = useRoomPresence(() => `doc:${route.params.id}`)', '<p v-if="ready" />'),
        sfc('const presence = useRoomPresence(\'doc:1\')', '<p v-if="presence.ready.value" />'),
        'const ready = useRoomPresence(() => \'doc:1\').ready',
      ],
      skips: [
        'await document.fonts.ready',
        'const registration = await navigator.serviceWorker.ready',
        sfc('const presence = useRoomPresence(\'doc:1\')\nawait document.fonts.ready', '<p />'),
      ],
    },
    'useChat().canLoadMore': {
      finds: [
        sfc('const { messages, canLoadMore, loadMore } = useChat(api.chat)', '<button v-if="canLoadMore" @click="loadMore" />'),
        sfc('const chat = useChat(api.chat)', '<button v-if="chat.canLoadMore.value" />'),
      ],
      skips: [
        'useInfiniteScroll(el, () => load(), { canLoadMore: () => !done.value })',
        sfc('const { data, canLoadMore } = usePaginatedQuery_experimental({ query: api.strips.list, args: {}, initialNumItems: 20 })', '<button v-if="data.canLoadMore" />'),
      ],
    },
    'useNotifications().canLoadMore': {
      finds: [sfc('const inbox = useNotifications({ limit: 10 })', '<button v-if="inbox.canLoadMore.value" />')],
      skips: ['useInfiniteScroll(list, more, { canLoadMore: () => inbox.hasMore.value })'],
    },
    'useSearch(query, { term, ...options })': {
      finds: ['const { results } = useSearch(api.messages.search, { term, debounce: 200 })', 'useSearch(api.search, {\n  term,\n})'],
      skips: ['const { results } = useSearch(api.messages.search, term, { debounce: 200 })', 'const { results } = useSearch(api.messages.search, term)'],
    },
    'useWorkflowStatus(query, { workflowId })': {
      finds: ['const status = useWorkflowStatus(api.workflows.status, { workflowId })'],
      skips: ['const status = useWorkflowStatus(api.workflows.status, workflowId)'],
    },
    'useUploadField({ claim, ...options })': {
      finds: ['const field = useUploadField({ claim: id => attach({ id }) })'],
      skips: ['const field = useUploadField(id => attach({ id }), { accept: \'image/*\' })'],
    },
    'listError': {
      finds: ['const { sessions, listError } = useSessions()', 'sessions.listError.value'],
      skips: ['const { sessions, error } = useSessions()', 'const listErrors = []'],
    },
    'useFlag(key, options)': {
      finds: ['const { isEnabled } = useFlag(\'beta\')', 'const { isEnabled, isLoading } = await useFlag(key, { server: false })', 'await useFlag(\'beta\')', 'if (useFlag(\'beta\').isEnabled.value) open()'],
      skips: ['const flags = useAdminFlags()', 'const isBeta = useFlag(\'beta\')', 'const isBeta = useFlag(key, { server: false })', 'if (useFlag(\'beta\').value) open()', 'const { error } = useSessions()'],
    },
    '<AuthForm @success>': {
      finds: ['<AuthForm title="Sign in" @success="go" />', '<AuthForm\n  v-on:success="go"\n/>', '<auth-form @success="go" />', '<AuthForm @step="(step) => step > 1 && track(step)" @success="go" />'],
      skips: ['<AuthForm @signed-in="go" />', '<UploadField @success="go" />'],
    },
    '@step': {
      finds: ['<AuthForm @step="track" />', '<OnboardingFlow :steps="steps" @step="track" />'],
      skips: ['<AuthForm @step-changed="track" />', '<Wizard @step="track" />'],
    },
    '<ReauthenticateDialog @cancelled>': {
      finds: ['<ReauthenticateDialog @cancelled="close" />'],
      skips: ['<ReauthenticateDialog @canceled="close" />'],
    },
    '<OnboardingFlow @done>': {
      finds: ['<OnboardingFlow @done="next" />'],
      skips: ['<OnboardingFlow @completed="next" />', '<HowDidYouHear @done="next" />'],
    },
    '<HowDidYouHear @done>': {
      finds: ['<HowDidYouHear @done="next" />'],
      skips: ['<HowDidYouHear @answered="next" />', '<OnboardingFlow @done="next" />'],
    },
    '<CancelFlow @close>': {
      finds: ['<CancelFlow v-if="open" @close="open = false" />'],
      skips: ['<CancelFlow @closed="open = false" />', '<UModal @close="open = false" />'],
    },
    '@checkout': {
      finds: ['<PricingTable @checkout="open" />', '<GiftForm @checkout="done" />', '<PricingTable :disabled="seats > 10" @checkout="open" />', '<pricing-table @checkout="open" />'],
      skips: ['<PricingTable @checkout-opened="open" />', '<Cart @checkout="pay" />'],
    },
    '<BillingHistory @invoice>': {
      finds: ['<BillingHistory @invoice="open" />'],
      skips: ['<BillingHistory @invoice-opened="open" />'],
    },
    '@error': {
      finds: ['<AuthForm @error="show" />', '<PricingTable :plans="plans" @error="(message) => toast(message)" />', '<BillingCheckoutLink :product-ids="[id]" @error="error = getBackendError($event)" />', '<billing-portal-link @error="show" />'],
      skips: ['<UploadField @error="show" />', '<ContactForm @error="show" />'],
    },
    '<Gate> #placeholder': {
      finds: ['<Gate feature="export">\n  <Export />\n  <template #placeholder><Spinner /></template>\n</Gate>'],
      skips: ['<Gate feature="export">\n  <template #loading><Spinner /></template>\n</Gate>', '<ClientOnly><template #placeholder>…</template></ClientOnly>'],
    },
    '<AccessDenied> #title, #message, #actions': {
      finds: ['<AccessDenied>\n  <template #title>Owners only</template>\n</AccessDenied>', '<AccessDenied reason="workspace">\n  <template v-slot:actions>…</template>\n</AccessDenied>'],
      skips: ['<AccessDenied>\n  <template #header>Owners only</template>\n</AccessDenied>', '<AccessDenied />\n<UCard><template #title>Hi</template></UCard>'],
    },
    '<SecuritySettings> #twoFactor': {
      finds: ['<SecuritySettings>\n  <template #twoFactor="{ twoFactor }">…</template>\n</SecuritySettings>', '<security-settings :sections="sections">\n  <template v-slot:twoFactor>…</template>\n</security-settings>'],
      skips: ['<SecuritySettings>\n  <template #two-factor>…</template>\n</SecuritySettings>', '<SecuritySettings />\n<TwoFactorCard><template #twoFactor>…</template></TwoFactorCard>'],
    },
    '<SecuritySettings :sections> \'twoFactor\'': {
      finds: ['<SecuritySettings :sections="[\'passkeys\', \'twoFactor\']" />', 'const sections: SecuritySection[] = [\'twoFactor\', \'sessions\']', 'const shown = computed(() => (hasApp ? [\'passkeys\', \'twoFactor\'] : [\'passkeys\']))\n</script>\n<template>\n  <SecuritySettings :sections="shown" />\n</template>', '<security-settings :sections="sections" />\n<script setup>\nconst sections = ["twoFactor"]\n</script>'],
      skips: ['<SecuritySettings :sections="[\'passkeys\', \'two-factor\']" />', 'const tables = [\'user\', \'twoFactor\']', 'useTwoFactor()', '<SecuritySettings />\n<script setup>\nconst { twoFactor } = useSecuritySettings()\n</script>'],
    },
    'useAuthFormView(part)': {
      finds: ['import { useAuthFormView } from \'#backend/runtime/auth/components/auth-form\'', 'const view = useAuthFormView(\'AuthFormCode\')'],
      skips: ['const view = injectAuthFormContext(\'AuthFormCode\')', 'const view = useAuthFormViewer()'],
    },
    'useAdmin()': {
      finds: ['const admin = useAdmin({ search })', 'const { users, ban } = useAdmin()'],
      skips: ['const flags = useAdminFlags()', 'const admin = useAdminDirectory({ search })', 'const role = isAdmin(user)'],
    },
    'useFlagAdmin()': {
      finds: ['const { flags, setFlag } = useFlagAdmin()'],
      skips: ['const flags = useAdminFlags()', 'const on = useFlag(\'beta\')'],
    },
    'useLegalDetail(field, labels)': {
      finds: ['const detail = useLegalDetail(() => props.field, () => props.labels)', 'useLegalDetail(field, overrides)'],
      skips: ['const detail = useLegalDetail(() => props.field, { labels: () => props.labels })', 'useLegalDetail(\'contact\')'],
    },
    'useCancelFlow().error': {
      finds: ['<p role="alert">{{ flow.error.value }}</p>', 'flow.error.value === \'Your plan could not be canceled\'', 'const text = `Failed: ${flow.error.value}`'],
      skips: ['<p v-if="flow.error.value">{{ flow.errorText.value }}</p>', 'flow.error.value?.code === \'not_found\''],
    },
    'useWithdrawalButton().error': {
      finds: ['{{ withdrawal.error.value }}', 'withdrawal.error.value + \'.\''],
      skips: ['{{ withdrawal.errorText.value }}', 'if (withdrawal.error.value?.code === \'conflict\') retry()'],
    },
    'useLegalVersion(kind, labels)': {
      finds: ['const version = useLegalVersion(() => props.kind, () => props.labels)'],
      skips: ['const { text } = useLegalVersion(() => props.kind, { labels: () => props.labels })', 'useLegalVersion(\'terms\')'],
    },
    // A type named by a common word is found where it is imported, not in an app's own copy.
    ...Object.fromEntries(['Email', 'Account', 'Storage', 'Billing', 'Notifications'].map(name => [name, {
      finds: [`import type { ${name} } from 'nuxt-backend/server'`, `import { setupAi, type ${name},\n  other } from "nuxt-backend/ai"`],
      skips: [`<h1>${name}</h1>`, `import { ${name} } from './own'\nimport { defineBackend } from 'nuxt-backend/server'`],
    }])),
    'isRefused': {
      finds: [sfc('const access = useAccessAdmin()', '<p v-if="access.isRefused.value" />'), 'const { console, isRefused } = useWaitlistAdmin()'],
      skips: [sfc('const access = useAdminAccess()', '<p v-if="access.error.value?.code === \'forbidden\'" />')],
    },
  }

  it.each(Object.entries(SHAPES))('`%s` finds each shape it is read in, and nothing else', (from, { finds, skips }) => {
    const entry = RENAMES.find(item => item.from === from)!
    const pattern = new RegExp(entry.match!)
    for (const text of finds) expect(pattern.test(text), text).toBe(true)
    for (const text of skips) expect(pattern.test(text), text).toBe(false)
  })

  it('finds a use once, under the composable it came from', () => {
    const text = sfc('const form = useContactForm()', '<label v-if="!form.signedIn.value" />')
    const hits = RENAMES.filter(entry => entry.match && /\bsignedIn\b/.test(entry.from) && new RegExp(entry.match).test(text))
    expect(hits.map(entry => entry.from)).toEqual(['useContactForm().signedIn'])
  })

  // A landed row that sends a helper to a key of defineBackend names a key
  // that exists: the options are read off BackendOptions in the sources, and
  // a nested key (`access: { waitlist }`) off the option type that key takes.
  it.each(RENAMES.filter(entry => entry.to?.startsWith('defineBackend({ ')).map(entry => [entry.from, entry.to!] as const))('`%s` points at a key defineBackend takes: %s', (_from, to) => {
    const block = (source: string, name: string) => {
      const start = source.search(new RegExp(`^export interface ${name}\\b[^{]*\\{`, 'm'))
      expect(start, name).toBeGreaterThanOrEqual(0)
      return source.slice(start, source.indexOf('\n}', start))
    }
    const keysOf = (body: string) => new Map([...body.matchAll(/^ {2}(\w+)\??: ([\w<>.]+)/gm)].map(([, key, type]) => [key!, type!]))
    const path = [...to.slice('defineBackend('.length).matchAll(/(\w+)/g)].map(([key]) => key)
    const options = keysOf(block(readFileSync('src/convex/server.ts', 'utf8'), 'BackendOptions'))
    expect([...options.keys()], to).toContain(path[0])
    if (path.length > 1) {
      const nested = keysOf(block(readFileSync('src/convex/core/options.ts', 'utf8'), options.get(path[0]!)!))
      expect([...nested.keys()], to).toContain(path[1])
    }
  })
})

describe('the label keys 0.7.0 drops', () => {
  // Every key of 0.6.0's label registry (test/fixtures/upgrade/0.6.0/labels.json)
  // that 0.7.0's lacks: copy an app may have set, which nothing reads now.
  const flat = (tree: LabelTree, prefix = ''): string[] => Object.entries(tree).flatMap(([key, value]) => typeof value === 'object' ? flat(value, `${prefix}${key}.`) : [`${prefix}${key}`])
  const now = new Set(flat(LABELS))
  const gone = (oldLabelKeys as string[]).filter(key => !now.has(key))
  const rows = RENAMES.filter(entry => entry.kind === 'label')

  it('each have a row, batched by the change that dropped them', () => {
    expect(gone.length).toBeGreaterThan(0)
    expect(gone.filter(key => !rows.some(row => key === row.from || key.startsWith(`${row.from}.`)))).toEqual([])
  })

  it('name only keys 0.6.0 had and 0.7.0 lacks', () => {
    for (const row of rows) expect(gone.some(key => key === row.from || key.startsWith(`${row.from}.`)), row.from).toBe(true)
  })
})
