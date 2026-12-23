/**
 * Reference › Backend › Hooks and guarantees: the hooks of `defineBackend`,
 * then every other function an app hands the package to call, read from the
 * option types, with what the package promises about each call: the `@guarantee`
 * tag on the option's own doc comment, beside the code that keeps it. A hook
 * without a description, the tag, or one of its five items fails the lookup.
 */
import { blocks, table } from './markdown.mjs'
import { firstSentence, interfaceFields, tagItems, ts } from './source.mjs'

/** The option types that carry hooks: the helper, the file, the interface and the prefix its members take, or how one is written. */
const HOOK_SOURCES = [
  ['defineBackend', 'src/convex/server.ts', 'BackendHooks', name => `hooks: { '${name}' }`],
  ['defineBackend', 'src/convex/auth/types.ts', 'AuthIntegrations', name => `auth: { ${name} }`],
  ['defineBackend', 'src/convex/auth/types.ts', 'WorkspaceOptions', name => `auth: { workspaces: { ${name} } }`],
  ['defineBackend', 'src/convex/billing/types/setup.ts', 'SetupBillingConfig', name => `billing: { ${name} }`],
  ['defineBackend', 'src/convex/email/inbound/index.ts', 'InboundOptions', name => `email: { inbound: { ${name} } }`],
  ['defineBackend', 'src/convex/access/index.ts', 'MemberTicketsOptions', name => `access: { memberTickets: { ${name} } }`],
  ['storage.shareable', 'src/convex/data/storage.ts', 'ShareableOptions', ''],
  ['storage.acceptUpload', 'src/convex/data/storage.ts', 'AcceptUploadOptions', ''],
]

/** The items every `@guarantee` tag states, in the order the page shows them. */
const ITEMS = ['Runs', 'Delivery', 'Order', 'When it throws', 'Idempotency']

/** Whether an option is a hook of the app's: a function, or a named `Can…` function type. What `defineBackend` hands a domain itself is `@internal`. */
function isHook(field) {
  const node = field.typeNode
  if (!node || ts.getJSDocTags(field.node).some(tag => tag.tagName.text === 'internal')) return false
  if (ts.isFunctionTypeNode(node) || (ts.isParenthesizedTypeNode(node) && ts.isFunctionTypeNode(node.type))) return true
  if (ts.isUnionTypeNode(node)) return node.types.some(type => ts.isFunctionTypeNode(type))
  return /(?:^|<)Can[A-Z]\w*\b/.test(field.type)
}

/** One hook's description and guarantees; throws when either is missing. */
function hookOf(helper, file, name, prefix, field) {
  const where = `${file}: ${name}.${field.name}`
  const guarantee = tagItems(field.node, 'guarantee')
  if (!guarantee) throw new Error(`${where} is a hook with no @guarantee tag`)
  const missing = ITEMS.filter(item => !guarantee[item])
  if (missing.length) throw new Error(`${where}'s @guarantee lacks ${missing.join(', ')}`)
  if (!field.doc) throw new Error(`${where} is a hook with no description`)
  return { helper, option: typeof prefix === 'function' ? prefix(field.name) : `${prefix}${field.name}`, doc: firstSentence(field.doc), guarantee }
}

/** Every hook an app may pass, in the order their option types declare them. */
function hooks() {
  return HOOK_SOURCES.flatMap(([helper, file, name, prefix]) => interfaceFields(file, name).filter(isHook).map(field => hookOf(helper, file, name, prefix, field)))
}

/** A guarantee item as a table cell: its first letter raised. */
const sentence = text => text.replace(/^[a-z]/, letter => letter.toUpperCase())

/** One section per hook: what it is for, then what the package promises about each call. */
export function hooksSections() {
  return blocks(hooks().map(({ helper, option, doc, guarantee }) => blocks(
    `### \`${helper}({ ${option} })\``,
    doc,
    table(ITEMS, [ITEMS.map(item => sentence(guarantee[item]))]),
  )))
}
