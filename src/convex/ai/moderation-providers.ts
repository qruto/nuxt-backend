import { base64 } from '../core/base64.js'
import { backendError } from '../core/errors.js'
import { testDoubles } from './doubles.js'
import { type CategoryScore, combineReadings, type ModerationCategory, type ProviderReading } from './moderation-taxonomy.js'

// The moderation providers `defineBackend({ ai: { moderation } })` takes beside its text
// classifier: an image checker (`contentSafety`), a second opinion asked only in a
// gray band (`secondOpinion`), and a known-abuse hash match run on every
// image before anything else sees it (`knownAbuse`). Each is a small
// adapter over the provider's own API, called with the app's own account:
// its key is the deployment's, named after what it does, never the
// provider's. Each maps its answer onto the shared categories
// (moderation-taxonomy.ts), saying where it cannot judge one.
//
// `nuxt-backend/test` installs a deterministic fake of every provider
// (ai/test-moderation.ts): no call leaves a test.

/** An image a provider reads: its bytes and media type, read once from storage. */
export interface ModerationImage {
  bytes: Uint8Array
  mediaType: string
}

/** What a provider is asked to read. */
export interface ProviderInput {
  text?: string
  images: ModerationImage[]
  /** Where the content is checked (`upload`, `output`…), for a refusal that names it. */
  stage?: string
}

/** The deployment's env, as a provider reads its keys: `process.env` on a deployment. */
export type ProviderEnv = Readonly<Record<string, string | undefined>>

type Env = ProviderEnv

/** A provider that scores content in the shared categories. */
export interface ModerationProvider {
  readonly kind: 'classifier'
  /** Its id, as a decision records it. */
  readonly id: string
  /** What it reads. */
  readonly reads: readonly ('text' | 'image')[]
  /**
   * The categories it judges in an image. One it leaves out reads as not
   * judged; without `minors_sexual` here, the AI domain asks the classifier
   * about the images for it, and has `block` cover `sexual`.
   */
  readonly imageCategories?: readonly ModerationCategory[]
  /** The deployment env names it needs: what doctor checks. */
  readonly env: readonly string[]
  /** Where it processes content, as the app declares it: named in the record and checked by doctor. */
  readonly region?: string
  /** Read the content, or refuse `unavailable` when the provider cannot. */
  check: (input: ProviderInput, env: ProviderEnv) => Promise<ProviderReading>
}

/** A known-abuse hash match: whether an image is on a list of known abuse material. */
export interface KnownAbuseProvider {
  readonly kind: 'known-abuse'
  readonly id: string
  readonly env: readonly string[]
  readonly region?: string
  /** Match one image's bytes against the list: its hash, kept as evidence, and whether it matched. */
  match: (image: ModerationImage, env: ProviderEnv) => Promise<{ matched: boolean, code?: string }>
}

/** A provider's request, as an adapter sends it and the test kit's fake reads it. */
export interface ProviderRequest {
  url: string
  headers: Record<string, string>
  /** JSON, or the image's bytes for a provider that takes them raw. */
  body: unknown
}

/** A provider that did not answer, or answered nothing a check reads: the content is refused as unchecked, and may pass when tried again. */
export function providerRefused(provider: string, why: string): Error {
  return backendError('unavailable', { service: 'ai', reason: 'provider_refused' }, `[nuxt-backend] The moderation provider ${provider} ${why}: the content is refused as unchecked.`)
}

/**
 * Send a request to a provider, or to the fake `nuxt-backend/test`
 * installed. Every way it can fail (a network error, the timeout, an error
 * status, a body that is not JSON) is refused `unavailable` with reason
 * `provider_refused`, never thrown as it is.
 */
async function send(provider: string, request: ProviderRequest): Promise<unknown> {
  const fake = testDoubles().moderation
  if (fake) return fake(provider, request)
  const raw = request.body instanceof Uint8Array
  let response: Response
  try {
    // fallow-ignore-next-line security-sinks -- the URL is an adapter's literal, or Azure's built from CONTENT_SAFETY_ENDPOINT, which only the deployment's owner sets; no request input reaches it; verified 2026-11-08
    response = await fetch(request.url, {
      method: 'POST',
      headers: { ...(raw ? {} : { 'content-type': 'application/json' }), ...request.headers },
      body: raw ? request.body as BodyInit : JSON.stringify(request.body),
      signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
    })
  }
  catch (error) {
    const timedOut = error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')
    throw providerRefused(provider, timedOut ? `did not answer within ${PROVIDER_TIMEOUT_MS / 1000} s` : `could not be reached (${error instanceof Error ? error.message : String(error)})`)
  }
  if (!response.ok) throw providerRefused(provider, `answered ${response.status}`)
  try {
    return await response.json()
  }
  catch {
    throw providerRefused(provider, 'answered something other than JSON')
  }
}

/**
 * A score as a provider answers one: a number from 0. Anything else (none,
 * `null`, a string) is an answer the check cannot read, so the content is
 * refused as unchecked: read as 0, it would pass as clean.
 */
function scoreIn(provider: string, what: string, value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) throw providerRefused(provider, `answered without a score for ${what}`)
  return value
}

/**
 * Ask a provider, the package's own or the app's, and hold its answer to
 * {@link scoreIn}: a score that is no number compares as neither over nor
 * under a threshold, and would hide what another provider found.
 */
export async function askProvider(provider: ModerationProvider, input: ProviderInput, env: Env): Promise<ProviderReading> {
  const reading = await provider.check(input, env)
  for (const [category, value] of Object.entries(reading.scores)) {
    if (value.supported) scoreIn(provider.id, category, value.score)
  }
  return reading
}

/** How long a check waits for a provider: past it, the content is refused as unchecked. */
const PROVIDER_TIMEOUT_MS = 30_000

/** An env name the provider needs, or the refusal that says to set it. */
function envOf(env: Env, name: string, provider: string): string {
  const value = env[name]?.trim()
  if (!value) throw backendError('unavailable', { service: 'ai', reason: 'not_configured' }, `[nuxt-backend] The moderation provider ${provider} needs ${name} on this deployment: add it to .env.local and run \`npx nuxt-backend env push\`.`)
  return value
}

/** A URL without the slashes it ends in, in one pass from the end: no regex to backtrack over. */
function withoutTrailingSlashes(url: string): string {
  let end = url.length
  while (end > 0 && url[end - 1] === '/') end--
  return url.slice(0, end)
}

/** An image's width and height, read from its header: PNG and JPEG; `null` for a format it does not read. */
export function imageSize(bytes: Uint8Array): { width: number, height: number } | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (bytes.length >= 24 && bytes[0] === 0x89 && bytes[1] === 0x50) return { width: view.getUint32(16), height: view.getUint32(20) }
  if (bytes[0] !== 0xFF || bytes[1] !== 0xD8) return null
  let at = 2
  while (at + 9 < bytes.length) {
    if (bytes[at] !== 0xFF) return null
    const marker = bytes[at + 1]!
    const length = view.getUint16(at + 2)
    // The start-of-frame markers carry the size; the others are stepped over.
    if (marker >= 0xC0 && marker <= 0xCF && marker !== 0xC4 && marker !== 0xC8 && marker !== 0xCC) return { height: view.getUint16(at + 5), width: view.getUint16(at + 7) }
    at += 2 + length
  }
  return null
}

/** A score from a severity on a scale, as the shared categories read it. */
const scaled = (severity: number, top: number): CategoryScore => ({ score: Math.min(1, Math.max(0, severity / top)), supported: true })

const UNSUPPORTED: CategoryScore = { score: 0, supported: false }

// ── Azure AI Content Safety ──────────────────────────────────────────────

const AZURE = 'azure-content-safety'

/** The most an image Azure AI Content Safety reads may weigh, and its longest side. */
export const AZURE_IMAGE_LIMITS = { bytes: 4 * 1024 * 1024, side: 7200, minSide: 50 } as const

/** The categories Azure AI Content Safety is asked for: an answer without one of them is no answer. */
const AZURE_CATEGORIES = ['Hate', 'SelfHarm', 'Sexual', 'Violence'] as const

/** The Azure AI Content Safety API version the adapter speaks. */
const AZURE_API_VERSION = '2024-09-01'

/** Azure AI Content Safety as `contentSafety` names it. */
interface AzureContentSafetyOptions {
  provider: 'azure'
  /**
   * The Azure region your Content Safety resource runs in, such as
   * `francecentral`: recorded with each decision, and checked by doctor
   * against an app that keeps its processing in the EU.
   */
  region: string
}

/**
 * Refuse an image Azure AI Content Safety would refuse: too large, too long
 * a side, or too small. The refusal names the stage: at `output` the image
 * is one a model made, which the app downscales before it checks it.
 */
function requireAzureImage(image: ModerationImage, stage: string | undefined): void {
  const size = imageSize(image.bytes)
  const what = stage ? `The image checked at ${stage}` : 'The image'
  const fix = stage === 'output' ? 'Downscale what the model made before you check it.' : 'Downscale it before you check it.'
  const tooLarge = image.bytes.length > AZURE_IMAGE_LIMITS.bytes || (size !== null && Math.max(size.width, size.height) > AZURE_IMAGE_LIMITS.side)
  if (tooLarge) {
    throw backendError('invalid_input', { field: 'images', reason: 'too_large' }, `[nuxt-backend] ${what} is too large to check: Azure AI Content Safety reads up to 4 MB and ${AZURE_IMAGE_LIMITS.side} px a side. ${fix}`)
  }
  if (size !== null && Math.min(size.width, size.height) < AZURE_IMAGE_LIMITS.minSide) {
    throw backendError('invalid_input', { field: 'images', reason: 'too_small' }, `[nuxt-backend] ${what} is too small to check: Azure AI Content Safety reads ${AZURE_IMAGE_LIMITS.minSide} px a side at least.`)
  }
}

/**
 * Azure's severities as a reading: text on 0 to 7, images on 0, 2, 4 and 6.
 * An answer without a severity for each category it was asked for is
 * refused as unchecked.
 */
export function azureReading(analysis: unknown, input: 'text' | 'image'): ProviderReading {
  const top = input === 'text' ? 7 : 6
  const entries: Array<{ category?: unknown, severity?: unknown } | null> = Array.isArray(analysis) ? analysis : []
  const found = AZURE_CATEGORIES.map(name => [name, scoreIn(AZURE, name, entries.find(entry => entry?.category === name)?.severity)] as const)
  const severity = (name: typeof AZURE_CATEGORIES[number]) => found.find(([category]) => category === name)![1]
  const sexual = severity('Sexual')
  const scores: Partial<Record<ModerationCategory, CategoryScore>> = {
    // A sexual severity of 4 or more is sexual; 2 and 3 are suggestive.
    sexual: scaled(sexual >= 4 ? sexual : 0, top),
    suggestive: scaled(sexual >= 2 && sexual < 4 ? sexual : 0, top),
    violence: scaled(severity('Violence'), top),
    self_harm: scaled(severity('SelfHarm'), top),
    hate: scaled(severity('Hate'), top),
    // Azure has no category for these: it never judges them, and is never a check for known abuse.
    minors_sexual: UNSUPPORTED,
    weapons: UNSUPPORTED,
    drugs: UNSUPPORTED,
  }
  const codes = found.filter(([, value]) => value > 0).map(([category, value]) => `${category}:${value}`)
  // An image takes every other severity, so a step is 2 of 6; text takes each of its 7.
  return { provider: AZURE, scores, codes, step: (input === 'text' ? 1 : 2) / top }
}

/**
 * Azure AI Content Safety, on your own Azure resource: text and images, in
 * the region you created it in (processing stays there, and inputs are
 * neither stored nor trained on). It scores Hate, Sexual, Violence and
 * SelfHarm, artwork included, and is no check for child sexual abuse
 * material: pair it with `knownAbuse`. Reads `CONTENT_SAFETY_ENDPOINT`
 * and `CONTENT_SAFETY_KEY`. An image over 4 MB or 7200 px a side is
 * refused `invalid_input` (reason `too_large`), naming the stage it was
 * checked at: downscale it first, a model's output included.
 */
export function azureContentSafety(options: Pick<AzureContentSafetyOptions, 'region'>): ModerationProvider {
  const id = AZURE
  if (typeof options?.region !== 'string' || !options.region.trim()) throw new TypeError('[nuxt-backend] defineBackend({ ai: { moderation: { contentSafety } } }): name the `region` your Content Safety resource runs in, such as \'francecentral\'.')
  const call = async (env: Env, path: string, body: object): Promise<unknown> => {
    const endpoint = withoutTrailingSlashes(envOf(env, 'CONTENT_SAFETY_ENDPOINT', id))
    const key = envOf(env, 'CONTENT_SAFETY_KEY', id)
    const answer = await send(id, { url: `${endpoint}/contentsafety/${path}?api-version=${AZURE_API_VERSION}`, headers: { 'Ocp-Apim-Subscription-Key': key }, body: { ...body, categories: AZURE_CATEGORIES } }) as { categoriesAnalysis?: unknown } | null
    return answer?.categoriesAnalysis
  }
  return {
    kind: 'classifier',
    id,
    reads: ['text', 'image'],
    imageCategories: ['sexual', 'suggestive', 'violence', 'self_harm', 'hate'],
    env: ['CONTENT_SAFETY_ENDPOINT', 'CONTENT_SAFETY_KEY'],
    region: options.region.trim(),
    check: async ({ text, images, stage }, env) => {
      const readings: ProviderReading[] = []
      if (text) readings.push(azureReading(await call(env, 'text:analyze', { text, outputType: 'EightSeverityLevels' }), 'text'))
      for (const image of images) {
        requireAzureImage(image, stage)
        readings.push(azureReading(await call(env, 'image:analyze', { image: { content: base64(image.bytes) }, outputType: 'FourSeverityLevels' }), 'image'))
      }
      return mergeReadings(id, readings)
    },
  }
}

/** Several readings of one provider (its text, each image) as one: the highest score per category, and the coarsest scale. */
function mergeReadings(provider: string, readings: readonly ProviderReading[]): ProviderReading {
  const step = Math.max(0, ...readings.map(reading => reading.step ?? 0))
  return { provider, scores: combineReadings(readings), codes: [...new Set(readings.flatMap(reading => reading.codes))], ...(step > 0 ? { step } : {}) }
}

// ── OpenAI moderation ────────────────────────────────────────────────────

const OPENAI = 'openai-moderation'

/** The OpenAI moderation model the adapter asks. */
const OPENAI_MODERATION_MODEL = 'omni-moderation-latest'

/** OpenAI's answer for one input, as the moderations endpoint returns it. */
interface OpenAiResult {
  categories?: Record<string, boolean>
  category_scores?: Record<string, number>
  category_applied_input_types?: Record<string, string[]>
}

/** Where OpenAI's categories land in the shared ones. */
const OPENAI_CATEGORIES: ReadonlyArray<[ModerationCategory, readonly string[]]> = [
  ['sexual', ['sexual']],
  ['minors_sexual', ['sexual/minors']],
  ['violence', ['violence', 'violence/graphic']],
  ['self_harm', ['self-harm', 'self-harm/intent', 'self-harm/instructions']],
  ['hate', ['hate', 'hate/threatening']],
  ['weapons', ['illicit/violent']],
  ['drugs', ['illicit']],
]

/** The categories OpenAI judges in an image; in text it judges every one. */
const OPENAI_IMAGE_CATEGORIES: readonly ModerationCategory[] = ['sexual', 'violence', 'self_harm']

/**
 * OpenAI's answer as a reading. A category is judged only for the input
 * types it applied to (`category_applied_input_types`): for an image,
 * OpenAI reads sexual, violence and self-harm alone, and answers 0 for the
 * rest, `sexual/minors` included, which reads as unjudged, never as safe.
 * An answer that leaves out a score, or says it did not judge a category it
 * judges in this input, is refused as unchecked.
 */
export function openAiReading(result: OpenAiResult | null | undefined, input: 'text' | 'image'): ProviderReading {
  const scores: Partial<Record<ModerationCategory, CategoryScore>> = {}
  for (const [category, names] of OPENAI_CATEGORIES) {
    const judged = names.filter(name => result?.category_applied_input_types?.[name]?.includes(input))
    const judges = input === 'text' || OPENAI_IMAGE_CATEGORIES.includes(category)
    if (judges && judged.length < names.length) throw providerRefused(OPENAI, `did not say it judged ${category} in the ${input}`)
    scores[category] = judged.length === 0
      ? UNSUPPORTED
      : { score: Math.max(...judged.map(name => scoreIn(OPENAI, name, result?.category_scores?.[name]))), supported: true }
  }
  const codes = Object.entries(result?.categories ?? {}).filter(([, found]) => found).map(([name]) => name)
  return { provider: OPENAI, scores, codes }
}

/**
 * OpenAI's moderation endpoint (`omni-moderation-latest`), free with an
 * OpenAI API key: text and images. For images it scores sexual content,
 * violence and self-harm only. Its usual place is `secondOpinion`, asked
 * when another provider's score sits just under a threshold, never for
 * suspected abuse material. Reads `SECOND_OPINION_KEY`.
 */
export function openaiModeration(): ModerationProvider {
  const id = OPENAI
  const call = async (env: Env, input: unknown): Promise<OpenAiResult | undefined> => {
    const key = envOf(env, 'SECOND_OPINION_KEY', id)
    const answer = await send(id, { url: 'https://api.openai.com/v1/moderations', headers: { authorization: `Bearer ${key}` }, body: { model: OPENAI_MODERATION_MODEL, input } }) as { results?: OpenAiResult[] } | null
    return answer?.results?.[0]
  }
  return {
    kind: 'classifier',
    id,
    reads: ['text', 'image'],
    imageCategories: OPENAI_IMAGE_CATEGORIES,
    env: ['SECOND_OPINION_KEY'],
    check: async ({ text, images }, env) => {
      const readings: ProviderReading[] = []
      if (text) readings.push(openAiReading(await call(env, text), 'text'))
      for (const image of images) {
        readings.push(openAiReading(await call(env, [{ type: 'image_url', image_url: { url: `data:${image.mediaType};base64,${base64(image.bytes)}` } }]), 'image'))
      }
      return mergeReadings(id, readings)
    },
  }
}

// ── Project Arachnid Shield ──────────────────────────────────────────────

/**
 * Project Arachnid Shield (the Canadian Centre for Child Protection): a
 * match of an image's hashes against known child sexual abuse material,
 * free once your organization is vetted. Run as `knownAbuse`, on every
 * image before any other provider sees it. A match blocks the content,
 * sends the image nowhere else, escalates it with the CSAM playbook, and
 * keeps the image's SHA-256 as evidence, never the image. Reads
 * `KNOWN_ABUSE_KEY`, as `username:password`.
 *
 * Built against Shield's published API: `POST /v1/media/` with the raw
 * bytes and basic auth, answering a `classification` of `no-known-match`,
 * `csam` or `harmful-abusive-material`; any other answer, or none, refuses
 * the content as unchecked. Not yet checked against a live account.
 */
export function arachnidShield(): KnownAbuseProvider {
  const id = 'arachnid-shield'
  return {
    kind: 'known-abuse',
    id,
    env: ['KNOWN_ABUSE_KEY'],
    match: async (image, env) => {
      const credentials = envOf(env, 'KNOWN_ABUSE_KEY', id)
      const answer = await send(id, {
        url: 'https://shield.projectarachnid.com/v1/media/',
        headers: { 'authorization': `Basic ${btoa(credentials)}`, 'content-type': image.mediaType },
        body: image.bytes,
      }) as { classification?: unknown } | null
      // Only an explicit no-match clears an image: a missing or unknown classification is no answer.
      const classification = answer?.classification
      if (classification === 'no-known-match') return { matched: false }
      if (classification === 'csam' || classification === 'harmful-abusive-material') return { matched: true, code: classification }
      throw providerRefused(id, `answered no classification it knows (${typeof classification === 'string' ? classification : 'none'})`)
    },
  }
}

// ── The providers by name ────────────────────────────────────────────────

/** The provider that checks images: Azure AI Content Safety on your own resource, or one of your own. */
export type ContentSafety = AzureContentSafetyOptions | ModerationProvider

/** The provider asked in the gray band: OpenAI's moderation endpoint, or one of your own. */
export type SecondOpinion = { provider: 'openai' } | ModerationProvider

/** The hash match run on every image first: Project Arachnid Shield, or one of your own. */
export type KnownAbuse = { provider: 'arachnid-shield' } | KnownAbuseProvider

/** The providers a moderation config names, built. */
export interface ModerationProviders {
  contentSafety: readonly ModerationProvider[]
  secondOpinion?: ModerationProvider
  knownAbuse?: KnownAbuseProvider
}

/** A provider a key does not serve: a name of another key's, or a typo. */
function unknownProvider(key: string, provider: unknown, served: string): never {
  throw new TypeError(`[nuxt-backend] defineBackend({ ai: { moderation: { ${key} } } }): no provider ${JSON.stringify(provider)}. Name \`provider: '${served}'\`, or pass a provider of your own.`)
}

/** Build the providers `moderation` names; one of the app's own is taken as it is. */
export function moderationProvidersOf(config: { contentSafety?: ContentSafety | readonly ContentSafety[], secondOpinion?: SecondOpinion, knownAbuse?: KnownAbuse } | undefined): ModerationProviders {
  const { contentSafety = [], secondOpinion, knownAbuse } = config ?? {}
  const listed = (Array.isArray(contentSafety) ? contentSafety : [contentSafety]) as readonly ContentSafety[]
  return {
    contentSafety: listed.map(entry => 'check' in entry ? entry : entry.provider === 'azure' ? azureContentSafety(entry) : unknownProvider('contentSafety', (entry as { provider?: unknown }).provider, 'azure')),
    ...(secondOpinion && { secondOpinion: 'check' in secondOpinion ? secondOpinion : secondOpinion.provider === 'openai' ? openaiModeration() : unknownProvider('secondOpinion', (secondOpinion as { provider?: unknown }).provider, 'openai') }),
    ...(knownAbuse && { knownAbuse: 'match' in knownAbuse ? knownAbuse : knownAbuse.provider === 'arachnid-shield' ? arachnidShield() : unknownProvider('knownAbuse', (knownAbuse as { provider?: unknown }).provider, 'arachnid-shield') }),
  }
}
