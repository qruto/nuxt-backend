import { createRequire } from 'node:module'
import { join } from 'node:path'
import { deploymentEnvId, finding, type FindingId, type PreflightFinding } from '../findings'
import { GATEWAY_KEY_FIX, GATEWAY_ORDER_UNREAD, gatewayKeyIsTheFix } from '../../convex/core/capabilities/gateway-route'
import { backendFileName } from '../../backend-file'
import { aiFeatures, checksImages, chosenGateways, chosenRoutes, moderationProviders, mountsComponent, type NamedModerationProvider, namesModerationModel, type NamedGateway, namedModels, pinnedRegion } from '../../named-models'
import { DEFAULT_MODERATION_MODEL, routeKeyFor } from '../../convex/ai/model-id'
import type { ProductionPosture } from '../../cli/posture'

/** `a`, `a and b`, `a, b and c`. */
function listed(names: readonly string[]): string {
  return names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`
}

/** The provider package model ids reach the Convex AI Gateway through. */
const CONVEX_GATEWAY_PROVIDER = '@convex-dev/ai-sdk-provider'

/** The fix that sets the gateway key: `.env.local` and env push in dev, production's own key under `--prod`. */
const keyFix = (flag: string): string => flag ? GATEWAY_KEY_FIX.prod : GATEWAY_KEY_FIX.dev

/** Whether routes may send some model through the Convex AI Gateway: ones doctor cannot read may. */
export const routesNameConvex = (routes: Readonly<Record<string, readonly NamedGateway[]>> | 'unread' | undefined): boolean =>
  routes === 'unread' || Object.values(routes ?? {}).some(order => order.includes('convex'))

/** Whether an order may send calls through the Convex AI Gateway: the default one, one doctor cannot read, or one that names it. */
export const namesConvex = (order: readonly NamedGateway[] | 'unread' | undefined): boolean => order === undefined || order === 'unread' || order.includes('convex')

/** The spending limit the Convex AI Gateway counts against, and how to set it. */
const SPENDING_LIMIT = 'Cap its spend with `npx convex deployment usage-limits set` (the `aiGatewayCostDollars` limit).'

/** Whether the app installs the provider package the Convex AI Gateway is called through. */
export function convexGatewayProviderInstalled(rootDir: string): boolean {
  try {
    createRequire(join(rootDir, 'package.json')).resolve(`${CONVEX_GATEWAY_PROVIDER}/package.json`)
    return true
  }
  catch {
    return false
  }
}

/**
 * The route on Convex Cloud: the Convex AI Gateway with the provider
 * installed (a free plan falls back on the key, when it is set), the Vercel
 * AI Gateway with the key alone, else none.
 */
function cloudRouteFinding(id: FindingId, models: readonly string[], { keyed, provider, flag }: { keyed: boolean, provider: boolean, flag: string }): PreflightFinding {
  if (provider) {
    const fallback = keyed
      ? 'where the plan has none (a free plan), they go through the Vercel AI Gateway with AI_GATEWAY_API_KEY'
      : 'a free plan refuses it (AiGatewayDisabled), and with no AI_GATEWAY_API_KEY to fall back on, those calls are refused'
    return finding(id, 'pass', `${listed(models)} go through the Convex AI Gateway, which bills the team; ${fallback}. ${SPENDING_LIMIT}`)
  }
  if (keyed) {
    return finding(id, 'pass', `AI_GATEWAY_API_KEY is set on the deployment: ${listed(models)} go through the Vercel AI Gateway. Install ${CONVEX_GATEWAY_PROVIDER} to go through the Convex AI Gateway first.`)
  }
  return finding(
    id,
    'warn',
    `The backend names ${listed(models)}, but no model route is ready on the deployment: ${CONVEX_GATEWAY_PROVIDER} is not installed and AI_GATEWAY_API_KEY is not set, so those model calls are refused.`,
    `${keyFix(flag)} Or install ${CONVEX_GATEWAY_PROVIDER} (\`pnpm add ${CONVEX_GATEWAY_PROVIDER}\`) to use the Convex AI Gateway on a paid plan.`,
  )
}

/**
 * The route through the Convex AI Gateway, where the order leaves it alone
 * (`defineBackend({ ai: { gateway: 'convex' } })`) or where the Vercel AI Gateway before it
 * has no key: on Convex Cloud with the provider installed, a paid plan has it
 * and a free plan refuses it; a local deployment linked to a project has it
 * the same way, through that project's team; an anonymous local deployment
 * and a self-hosted one never do. No key is read.
 */
function convexRouteFinding(id: FindingId, models: readonly string[], { cloud, linked, local, provider, keyed, alone, flag }: RouteFacts & { alone: boolean }): PreflightFinding {
  const how = alone
    ? `defineBackend({ ai: { gateway: 'convex' } }) sends ${listed(models)} through the Convex AI Gateway alone`
    : `AI_GATEWAY_API_KEY is not set on the deployment, so ${listed(models)} go through the Convex AI Gateway, next in defineBackend({ ai: { gateway } })`
  const elsewhere = alone
    ? `Add 'vercel' to defineBackend({ ai: { gateway } }), then: ${keyFix(flag)}`
    : keyFix(flag)
  const install = `Install ${CONVEX_GATEWAY_PROVIDER} (\`pnpm add ${CONVEX_GATEWAY_PROVIDER}\`)`
  if (!provider) {
    // Where the key is a fix, it leads: status reads it as what the models lack.
    return finding(id, 'warn', `${how}, but ${CONVEX_GATEWAY_PROVIDER} is not installed: those model calls are refused.`, alone ? `${install}, or: ${elsewhere}` : `${elsewhere} Or: ${install}.`)
  }
  if (cloud || linked) {
    const unused = alone && keyed ? ' AI_GATEWAY_API_KEY is set on the deployment and never read.' : ''
    const whose = cloud ? 'the team' : 'the team of the project this local deployment is linked to'
    return finding(id, 'pass', `${how}, which bills ${whose}; a free plan refuses it (AiGatewayDisabled), and no other gateway is tried.${unused} ${SPENDING_LIMIT}`)
  }
  if (local) {
    const login = 'Run `npx convex login` to link the local deployment to a project on a paid plan, then restart `npx nuxt-backend dev`.'
    return finding(id, 'warn', `${how}, which an anonymous local deployment cannot reach: those model calls are refused.`, alone ? `${login} Or: ${elsewhere}` : `${elsewhere} Or: ${login}`)
  }
  return finding(id, 'warn', `${how}, which a self-hosted deployment never has: those model calls are refused.`, elsewhere)
}

/** What doctor knows of the route a model id takes: the backend's ids, and the deployment's kind. */
interface ModelRouteInput {
  models: readonly string[]
  local: boolean
  /** A local deployment linked to a project (`local:`, not `anonymous:`): it reaches the Convex AI Gateway on that team's plan. */
  linked: boolean
  /** Convex Cloud (dev, preview or production), where a paid plan has the Convex AI Gateway. */
  cloud: boolean
  /** The app installs the Convex AI Gateway's provider package. */
  provider: boolean
  prod: boolean
  /** The region `defineBackend({ ai: { inferenceRegion } })` pins every call to: only the Vercel AI Gateway serves it. */
  region?: string
  /** The order `defineBackend({ ai: { gateway } })` names as a literal; the default order (`['convex', 'vercel']`) without one; `unread` when it is no literal doctor reads. */
  gateways?: readonly NamedGateway[] | 'unread'
  /** The orders `defineBackend({ ai: { routes } })` gives some models, as a literal map; `unread` when it is no literal doctor reads. */
  routes?: Readonly<Record<string, readonly NamedGateway[]>> | 'unread'
}

/**
 * The route the backend's `provider/model` ids take, through the order
 * `defineBackend({ ai: { gateway } })` names. By default: the Convex AI Gateway, on Convex
 * Cloud with the provider package installed (a paid plan has it; a free plan
 * refuses it when called); the Vercel AI Gateway with `AI_GATEWAY_API_KEY`;
 * anywhere else those models are refused when called. Unset with none named,
 * nothing needs a route.
 */
export function gatewayKeyFinding(deployed: readonly string[], { models, local, linked, cloud, provider, prod, region, gateways = ['convex', 'vercel'], routes }: ModelRouteInput): PreflightFinding {
  const id = deploymentEnvId('AI_GATEWAY_API_KEY')
  const flag = prod ? ' --prod' : ''
  const keyed = deployed.includes('AI_GATEWAY_API_KEY')
  if (models.length === 0) {
    return finding(id, 'pass', keyed ? 'AI_GATEWAY_API_KEY is set on the deployment.' : 'AI_GATEWAY_API_KEY is not set, and no backend file names a provider/model id that needs a model route.')
  }
  if (gateways === 'unread' || routes === 'unread') return unreadOrderFinding(id, models, routes === 'unread' ? 'routes' : 'gateway')
  const routeless = Object.entries(routes ?? {}).find(([, order]) => !order.includes('vercel'))?.[0]
  if (region) return regionRouteFinding(id, models, { region, keyed, vercel: gateways.includes('vercel'), routeless, flag })
  const facts = { keyed, cloud, linked, local, provider, flag }
  const groups = routedGroups(models, gateways, routes)
  if (groups.length === 1 && groups[0]!.key === undefined) return orderRouteFinding(id, models, { gateways, ...facts })
  return routesFinding(id, groups.map(group => ({ group, found: orderRouteFinding(id, group.models, { gateways: group.order, ...facts }) })))
}

/**
 * The route of an order doctor cannot read: `gateway` or `routes` from a
 * variable or a shorthand, an empty list, a computed key, options spread
 * in, or two `defineBackend` calls that differ. Nothing is assumed, so nothing
 * is checked.
 */
function unreadOrderFinding(id: FindingId, models: readonly string[], option: 'gateway' | 'routes'): PreflightFinding {
  const literal = option === 'gateway' ? '\'convex\', \'vercel\' or a list of them' : 'a map of quoted model ids or patterns to \'convex\', \'vercel\' or a list of them'
  return finding(
    id,
    'warn',
    `${GATEWAY_ORDER_UNREAD}: defineBackend({ ai: { ${option} } }) is no literal it reads (a variable, the shorthand { ${option} }, ${option === 'gateway' ? 'an empty list' : 'a computed key'}, spread options, or two defineBackend calls that differ), so the route of ${listed(models)} is not checked.`,
    `Write \`${option}\` under the \`ai\` key of defineBackend as ${literal}, then run doctor again.`,
  )
}

/** The models one order sends: `defineBackend({ ai: { gateway } })`'s, or a route's (`key`). */
interface RouteGroup { key?: string, order: readonly NamedGateway[], models: string[] }

/** The named models by the order each takes: its `routes` key's, else `defineBackend({ ai: { gateway } })`'s. */
function routedGroups(models: readonly string[], gateways: readonly NamedGateway[], routes: Readonly<Record<string, readonly NamedGateway[]>> | undefined): RouteGroup[] {
  const groups = new Map<string | undefined, RouteGroup>()
  for (const model of models) {
    const key = routes ? routeKeyFor(model, routes) : undefined
    const group = groups.get(key) ?? { key, order: key === undefined ? gateways : routes![key]!, models: [] }
    group.models.push(model)
    groups.set(key, group)
  }
  return [...groups.values()]
}

const STATUS_RANK = { pass: 0, warn: 1, fail: 2 } as const

/**
 * The route finding under `defineBackend({ ai: { routes } })`: each route beside the
 * order, with the finding of the models it sends, worded for the route; the
 * worst of them decides. A route to the Convex AI Gateway alone says the key
 * is never read for its models.
 */
function routesFinding(id: FindingId, parts: ReadonlyArray<{ group: RouteGroup, found: PreflightFinding }>): PreflightFinding {
  const routed = (text: string, key: string) => text.replace(/defineBackend\(\{ ai: \{ gateway(?:: '[a-z]+')? \} \}\)/g, `its route '${key}' in defineBackend({ ai: { routes } })`)
  const said = parts.map(({ group, found }) => {
    if (group.key === undefined) return { ...found, message: `Under defineBackend({ ai: { gateway } })'s order: ${found.message}` }
    const unread = group.order.length === 1 && group.order[0] === 'convex' ? ` AI_GATEWAY_API_KEY is never read for ${listed(group.models)}.` : ''
    return { ...found, message: `Routed by '${group.key}' (${group.order.join(', then ')}): ${routed(found.message, group.key)}${unread}`, fixHint: routed(found.fixHint, group.key) }
  })
  const worst = said.reduce((a, b) => STATUS_RANK[b.status] > STATUS_RANK[a.status] ? b : a)
  // The key's own fix leads, as status reads the first hint to tell a missing key from a route that never reads it.
  const hints = [...new Set(said.map(part => part.fixHint).filter(Boolean))].sort((a, b) => Number(gatewayKeyIsTheFix({ fixHint: b })) - Number(gatewayKeyIsTheFix({ fixHint: a })))
  return finding(id, worst.status, said.map(part => part.message).join(' '), hints.join(' '))
}

/** What each route finding knows of the deployment: its kind, the provider package, the key, and the `--prod` flag a fix names. */
interface RouteFacts { cloud: boolean, linked: boolean, local: boolean, provider: boolean, keyed: boolean, flag: string }

/**
 * The route through `defineBackend({ ai: { gateway } })`'s order, with no region pinned:
 * the Vercel AI Gateway alone, the Convex AI Gateway alone, the Vercel one
 * first, or the default order.
 */
function orderRouteFinding(id: FindingId, models: readonly string[], { gateways, ...facts }: RouteFacts & { gateways: readonly NamedGateway[] }): PreflightFinding {
  const vercelFirst = gateways[0] === 'vercel'
  if (!gateways.includes('convex')) return vercelRouteFinding(id, models, facts)
  if (vercelFirst && facts.keyed) return finding(id, 'pass', `AI_GATEWAY_API_KEY is set on the deployment: ${listed(models)} go through the Vercel AI Gateway, first in defineBackend({ ai: { gateway } }).`)
  if (vercelFirst || !gateways.includes('vercel')) return convexRouteFinding(id, models, { ...facts, alone: !vercelFirst })
  return defaultRouteFinding(id, models, facts)
}

/** The route through the Vercel AI Gateway alone (`defineBackend({ ai: { gateway: 'vercel' } })`): the key decides. */
function vercelRouteFinding(id: FindingId, models: readonly string[], { keyed, flag }: RouteFacts): PreflightFinding {
  if (keyed) return finding(id, 'pass', `AI_GATEWAY_API_KEY is set on the deployment: ${listed(models)} go through the Vercel AI Gateway (defineBackend({ ai: { gateway: 'vercel' } })).`)
  return finding(id, 'warn', `defineBackend({ ai: { gateway: 'vercel' } }) sends ${listed(models)} through the Vercel AI Gateway alone, but AI_GATEWAY_API_KEY is not set on the deployment: those model calls are refused.`, keyFix(flag))
}

/** The route through the default order: the Convex AI Gateway, then the Vercel one with the key. */
function defaultRouteFinding(id: FindingId, models: readonly string[], { cloud, linked, local, provider, keyed, flag }: RouteFacts): PreflightFinding {
  // A local deployment linked to a project reaches the Convex AI Gateway as Convex Cloud does.
  if (cloud || linked) return cloudRouteFinding(id, models, { keyed, provider, flag })
  if (keyed) return finding(id, 'pass', `AI_GATEWAY_API_KEY is set on the deployment: ${listed(models)} go through the Vercel AI Gateway.`)
  return finding(
    id,
    'warn',
    `The backend names ${listed(models)}, but AI_GATEWAY_API_KEY is not set on the deployment${local && provider ? ', and an anonymous local deployment cannot reach the Convex AI Gateway: those model calls are refused' : ': those model calls are refused'}.`,
    local && provider ? `${keyFix(flag)} Or run \`npx convex login\` to link the local deployment to a project on a paid plan.` : keyFix(flag),
  )
}

/**
 * The route of calls pinned to a region (`defineBackend({ ai: { inferenceRegion } })`):
 * only the Vercel AI Gateway serves one, so the key decides, and an order
 * without `'vercel'` is refused by the AI domain itself.
 */
function regionRouteFinding(id: FindingId, models: readonly string[], { region, keyed, vercel, routeless, flag }: { region: string, keyed: boolean, vercel: boolean, routeless?: string, flag: string }): PreflightFinding {
  if (!vercel) {
    return finding(id, 'warn', `The backend pins its model calls to the '${region}' inference region, which only the Vercel AI Gateway serves, but defineBackend({ ai: { gateway } }) does not name 'vercel': defineBackend refuses the pin, and the push fails.`, 'Add \'vercel\' to defineBackend({ ai: { gateway } }), or drop inferenceRegion.')
  }
  if (routeless) {
    return finding(id, 'warn', `The backend pins its model calls to the '${region}' inference region, which only the Vercel AI Gateway serves, but the route for '${routeless}' in defineBackend({ ai: { routes } }) does not name 'vercel': defineBackend refuses the pin, and the push fails.`, `Add 'vercel' to the route for '${routeless}', or drop inferenceRegion.`)
  }
  if (keyed) return finding(id, 'pass', `AI_GATEWAY_API_KEY is set on the deployment: ${listed(models)} go through the Vercel AI Gateway, pinned to the '${region}' inference region.`)
  return finding(id, 'warn', `The backend pins its model calls to the '${region}' inference region, which only the Vercel AI Gateway serves, but AI_GATEWAY_API_KEY is not set on the deployment: ${listed(models)} are refused.`, keyFix(flag))
}

/**
 * The content-credentials signing pair, once the backend turns provenance on
 * (`defineBackend({ ai: { provenance } })` or a `ctx.storeImage` call): without both,
 * generated images carry the IPTC source type and no signed manifest, which
 * production cannot ship with.
 */
export function provenanceKeyFinding(name: 'PROVENANCE_PRIVATE_KEY' | 'PROVENANCE_CERTIFICATE', deployed: readonly string[], { on, prod }: { on: boolean, prod: boolean }): PreflightFinding {
  const id = deploymentEnvId(name)
  if (!on) return finding(id, 'pass', `${name} is not needed: no backend file turns provenance on.`)
  if (deployed.includes(name)) return finding(id, 'pass', `${name} is set on the deployment: generated images carry signed content credentials.`)
  const flag = prod ? ' --prod' : ''
  return finding(
    id,
    'warn',
    `The backend turns provenance on, but ${name} is not set on the deployment: generated images are stored with the IPTC source type only, no signed C2PA manifest (ai.provenance_unsigned).`,
    `Run \`npx nuxt-backend env push${flag}\`: it generates a signing key and its certificate when .env.local has none, keeps them there and sets them on the deployment.`,
  )
}

/**
 * `ai.chat` needs Convex's Agent component and `ai.knowledge` its RAG
 * component, each mounted by the app in `convex.config.ts`: without the
 * mount, every call is refused (`unavailable`).
 */
export function aiComponentsFinding(rootDir: string): PreflightFinding {
  const { chat, knowledge } = aiFeatures(rootDir)
  const missing = [
    ...chat && !mountsComponent(rootDir, '@convex-dev/agent') ? [{ call: 'ai.chat', pkg: '@convex-dev/agent', name: 'agent' }] : [],
    ...knowledge && !mountsComponent(rootDir, '@convex-dev/rag') ? [{ call: 'ai.knowledge', pkg: '@convex-dev/rag', name: 'rag' }] : [],
  ]
  if (missing.length === 0) {
    return finding('ai-components', 'pass', chat || knowledge ? 'The components the chats and knowledge stores run on are mounted.' : 'No backend file declares a chat or a knowledge store.')
  }
  return finding(
    'ai-components',
    'warn',
    `The backend declares ${listed(missing.map(entry => entry.call))}, but convex.config.ts does not mount ${listed(missing.map(entry => entry.pkg))}: every call is refused.`,
    missing.map(entry => `\`pnpm add ${entry.pkg}\`, then \`import ${entry.name} from '${entry.pkg}/convex.config'\` and \`app.use(${entry.name})\` in convex.config.ts`).join('; '),
  )
}

/** The Azure regions in the EU, where an app that pins its processing there keeps its moderation too. */
const EU_AZURE_REGIONS = new Set(['austriaeast', 'belgiumcentral', 'denmarkeast', 'francecentral', 'francesouth', 'germanynorth', 'germanywestcentral', 'italynorth', 'northeurope', 'polandcentral', 'spaincentral', 'swedencentral', 'swedensouth', 'westeurope'])

/**
 * The moderation providers the backend names (`defineBackend({ ai: { moderation } })`):
 * a known-abuse match beside image checks, and an Azure region in the EU
 * where the app pins its processing there. Each key has its own finding
 * ({@link moderationKeyFinding}).
 */
export function moderationProvidersFinding(rootDir: string): PreflightFinding {
  const id = 'ai-moderation-providers'
  const providers = moderationProviders(rootDir)
  if (providers.length === 0) return finding(id, 'pass', 'The backend names no moderation provider: its safety classifier checks content alone.')
  const knownAbuse = providers.some(provider => provider.id === 'arachnid-shield')
  const problems = [unmatchedImages(rootDir, knownAbuse), regionOutsideEu(rootDir, providers)].filter(problem => problem !== undefined)
  // No image provider the package ships judges minors in an image.
  const minors = checksImages(rootDir) ? ` ${MINORS_NOTE}` : ''
  if (problems.length === 0) return finding(id, 'pass', `The backend names ${listed(providers.map(provider => provider.id))}${knownAbuse ? ', a known-abuse match first' : ''}.${minors}`)
  return finding(id, 'warn', `${problems.map(problem => problem.message).join(' ')}${minors}`, problems.map(problem => problem.fix).join(' '))
}

/** Where new abuse material in an image is caught, when no image provider judges minors: the classifier, or `sexual`. */
const MINORS_NOTE = 'No image provider judges minors in an image: child sexual abuse material no hash list knows is caught as `S4` by a classifier that reads images (Llama Guard 4), and otherwise only as `sexual`, which `block` covers.'

/** What one check of the moderation providers found wrong, and its fix. */
interface ProviderProblem { message: string, fix: string }

/** The keys the moderation providers read on the deployment. */
const MODERATION_KEYS = new Set<string>(['CONTENT_SAFETY_ENDPOINT', 'CONTENT_SAFETY_KEY', 'SECOND_OPINION_KEY', 'KNOWN_ABUSE_KEY'])

/** Whether `name` is a key a moderation provider reads. */
export function isModerationKey(name: string): boolean {
  return MODERATION_KEYS.has(name)
}

/**
 * A moderation provider's key, once the backend names a provider that reads
 * it: without it, the provider refuses every check, and the content it would
 * check is refused as unchecked.
 */
export function moderationKeyFinding(name: string, providers: readonly NamedModerationProvider[], deployed: readonly string[], { prod }: { prod: boolean }): PreflightFinding {
  const id = deploymentEnvId(name)
  const readers = providers.filter(provider => provider.env.includes(name)).map(provider => provider.id)
  if (readers.length === 0) return finding(id, 'pass', `${name} is not needed: no backend file names a moderation provider that reads it.`)
  if (deployed.includes(name)) return finding(id, 'pass', `${name} is set on the deployment: ${listed(readers)} can check content.`)
  return finding(
    id,
    'warn',
    `The backend names ${listed(readers)}, but ${name} is not set on the deployment: every check it is asked for is refused, and the content is refused as unchecked.`,
    `Add ${name} to .env.local and run \`npx nuxt-backend env push${prod ? ' --prod --yes' : ''}\`.`,
  )
}

/** Image checks with no known-abuse match before them. */
function unmatchedImages(rootDir: string, knownAbuse: boolean): ProviderProblem | undefined {
  if (knownAbuse || !checksImages(rootDir)) return undefined
  return { message: 'The backend checks images with no known-abuse match: no hash list stands between an upload of known child sexual abuse material and the other providers.', fix: 'Add `knownAbuse: { provider: \'arachnid-shield\' }` to defineBackend({ ai: { moderation } }) (free once your organization is vetted).' }
}

/** An Azure resource outside the EU, where the app pins its processing to the EU. */
function regionOutsideEu(rootDir: string, providers: readonly NamedModerationProvider[]): ProviderProblem | undefined {
  const azure = providers.find(provider => provider.id === 'azure-content-safety')
  if (pinnedRegion(rootDir) !== 'eu' || azure === undefined || EU_AZURE_REGIONS.has(azure.region ?? '')) return undefined
  const named = azure.region ? `'${azure.region}'` : 'no region'
  return { message: `The backend pins its model calls to the EU, but \`contentSafety\` names ${named}, which is no EU region: images it checks are processed outside the EU.`, fix: 'Create the Content Safety resource in an EU region, such as francecentral, and name it as the `region` of `contentSafety`.' }
}

/** Which gateway answers first, in an order, on what doctor knows of the deployment: `undefined` when neither can. */
function answeringGateway(order: readonly NamedGateway[], { keyed, convex }: { keyed: boolean, convex: boolean }): NamedGateway | undefined {
  return order.find(gateway => gateway === 'vercel' ? keyed : convex)
}

/**
 * Whether the backend's image checks can run: the default classifier
 * follows the gateway that answers, and the Vercel AI Gateway's
 * (gpt-oss-safeguard) reads text only, so a check with images there is
 * refused as unchecked. A classifier the app names is its
 * own call; a backend that checks no images needs nothing.
 */
export function moderationImagesFinding(rootDir: string, deployed: readonly string[], { cloud, linked, prod }: { cloud: boolean, linked: boolean, prod: boolean }): PreflightFinding {
  const id = 'ai-moderation-images'
  if (!checksImages(rootDir)) return finding(id, 'pass', 'No backend file checks images with the safety classifier.')
  if (namesModerationModel(rootDir)) return finding(id, 'pass', 'The backend checks images with the classifier it names in defineBackend({ ai: { moderation: { model } } }).')
  const order = chosenGateways(rootDir)
  const routes = chosenRoutes(rootDir)
  if (order === 'unread' || routes === 'unread') return finding(id, 'pass', `${GATEWAY_ORDER_UNREAD}, so which classifier checks the backend's images is not known.`)
  const pinned = pinnedRegion(rootDir) !== undefined
  const convex = (cloud || linked || prod) && convexGatewayProviderInstalled(rootDir)
  // A route for the default classifier's id goes before defineBackend({ ai: { gateway } })'s order.
  const routed = routes ? routeKeyFor(DEFAULT_MODERATION_MODEL, routes) : undefined
  const classifierOrder = routed === undefined ? order ?? ['convex', 'vercel'] : routes![routed]!
  const answers = pinned ? 'vercel' : answeringGateway(classifierOrder, { keyed: deployed.includes('AI_GATEWAY_API_KEY'), convex })
  if (answers !== 'vercel') return finding(id, 'pass', 'The backend checks images with Llama Guard 4, through the Convex AI Gateway, which reads them.')
  return finding(
    id,
    'warn',
    `The backend checks images, but its default safety classifier goes through the Vercel AI Gateway here${pinned ? ' (inference is pinned to a region)' : ''}, where it is openai/gpt-oss-safeguard-20b, which reads text only, so every check with images is refused as unchecked.`,
    pinned
      ? `Name a classifier that reads images and that a host in the region serves, in defineBackend({ ai: { moderation: { model } } }), or an image provider in moderation.contentSafety.`
      : `Name a classifier that reads images: defineBackend({ ai: { moderation: { model: '${DEFAULT_MODERATION_MODEL}' } } }), which either gateway serves.`,
  )
}

/**
 * A sandbox production, a public demo anyone may sign up to, refuses every
 * model call (`not_ready`, reason `no_budget`) until the AI domain names a
 * `spendLimit`. No finding off a sandbox, or for a backend with no AI.
 */
export function aiSpendLimitFinding(rootDir: string, posture: ProductionPosture): PreflightFinding[] {
  if (posture.environment !== 'sandbox') return []
  const { ai, spendLimit } = aiFeatures(rootDir)
  if (!ai) return []
  if (spendLimit) return [finding('ai-spend-limit', 'pass', 'Production is a sandbox, and the `ai` key of defineBackend sets a daily spendLimit: AI pauses itself once a day costs that much.')]
  return [finding(
    'ai-spend-limit',
    'warn',
    'Production is a sandbox (BACKEND_ENVIRONMENT=sandbox), and the `ai` key of defineBackend sets no spendLimit: every metered call, stream, job and chat reply is refused (not_ready, reason no_budget).',
    `Pass \`spendLimit: { usdPerDay }\` to ${aiOptionsAt(rootDir)}: once a UTC day costs that much, pause_ai turns on until the day ends.`,
  )]
}

/** Where the AI options are set: the `ai` key of defineBackend. */
function aiOptionsAt(rootDir: string): string {
  return `the \`ai\` key of defineBackend in ${backendFileName(rootDir)}`
}

/** Each gateway by name, and its own cap in dollars: where it lives, and how to set it. Neither is read here. */
const GATEWAY_CAP: Readonly<Record<NamedGateway, { name: string, cap: string, fix: string }>> = {
  convex: {
    name: 'the Convex AI Gateway',
    cap: 'the team\'s spending limit, on its billing page',
    fix: 'For the Convex AI Gateway, set the team\'s spending limit on its billing page in the Convex dashboard.',
  },
  vercel: {
    name: 'the Vercel AI Gateway',
    cap: 'a budget on its key, the project or the team',
    fix: 'For the Vercel AI Gateway: `vercel ai-gateway budgets set api-key <the key production holds> --amount <dollars> --refresh-period monthly`.',
  },
}

/**
 * The gateways production's model calls go through: in each order
 * `defineBackend({ ai: { gateway, routes } })` gives the backend's models, the first that
 * answers there; the Vercel AI Gateway alone for calls pinned to a region,
 * once production holds its key. None when no model is named, the order is
 * no literal doctor reads, or nothing answers (the route finding says each
 * of those).
 */
function productionGateways(rootDir: string, deployed: readonly string[], cloud: boolean): NamedGateway[] {
  const models = namedModels(rootDir)
  const order = chosenGateways(rootDir)
  const routes = chosenRoutes(rootDir)
  if (models.length === 0 || order === 'unread' || routes === 'unread') return []
  const keyed = deployed.includes('AI_GATEWAY_API_KEY')
  // A pinned call takes the Vercel AI Gateway or nothing: without its key, every one is refused.
  if (pinnedRegion(rootDir) !== undefined) return keyed ? ['vercel'] : []
  const facts = { keyed, convex: cloud && convexGatewayProviderInstalled(rootDir) }
  const answering = routedGroups(models, order ?? ['convex', 'vercel'], routes).map(group => answeringGateway(group.order, facts))
  return [...new Set(answering.filter((gateway): gateway is NamedGateway => gateway !== undefined))]
}

/**
 * Under --prod, what caps production's model spend in dollars: the AI domain's
 * daily `spendLimit`, which pauses AI alone, read from the backend; each
 * gateway's own cap, which doctor reads no account for, is named with how
 * to set it. A sandbox is `ai-spend-limit`'s; no finding for a backend with
 * no AI, or whose model calls go nowhere.
 */
export function aiGatewayBudgetFinding(rootDir: string, posture: ProductionPosture, { deployed, cloud }: { deployed: readonly string[], cloud: boolean }): PreflightFinding[] {
  if (posture.environment === 'sandbox') return []
  const { ai, spendLimit } = aiFeatures(rootDir)
  const gateways = ai ? productionGateways(rootDir, deployed, cloud) : []
  if (gateways.length === 0) return []
  const through = `Production's model calls go through ${gateways.map(gateway => GATEWAY_CAP[gateway].name).join(' and ')}`
  const unchecked = `Not checked: ${gateways.map(gateway => `${GATEWAY_CAP[gateway].name}'s own cap, ${GATEWAY_CAP[gateway].cap}`).join('; ')}, as doctor reads no account of ${gateways.length === 1 ? 'it' : 'theirs'}.`
  const fixes = gateways.map(gateway => GATEWAY_CAP[gateway].fix).join(' ')
  if (spendLimit) return [finding('ai-gateway-budget', 'pass', `${through}, and its daily spendLimit pauses AI once a UTC day's spend reaches it. ${unchecked}`, fixes)]
  return [finding(
    'ai-gateway-budget',
    'warn',
    `${through}, and the \`ai\` key of defineBackend sets no spendLimit: nothing doctor can read caps what they cost in dollars. ${unchecked}`,
    `Pass \`spendLimit: { usdPerDay }\` to ${aiOptionsAt(rootDir)}: once a UTC day costs that much, AI pauses itself until the day ends. And cap the gateway: ${fixes}`,
  )]
}
