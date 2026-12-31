import type { FunctionReference, GenericActionCtx, GenericDataModel } from 'convex/server'
import type { GenericId } from 'convex/values'
import { firstTime } from './first-time.js'
import { DIGITAL_SOURCE_TYPES, FORMAT_WRITERS, type FormatWriter, sniffFormat } from './formats.js'
import { type CredentialsProblem, readCredentials, type SigningCredentials, writeManifest } from './manifest.js'
import { mediaWriterOf } from './media-formats.js'
import { stamperOf } from './timestamp.js'
import { type Watermark, withWatermark } from './watermark.js'
import { toHex } from '../../core/tokens.js'
import { isRasterImage, sniffContentType } from '../../data/files.js'
import type { ModelCall } from '../models.js'
import { logBackend } from '../../core/log.js'

// Content credentials on what a model made (`defineBackend({ ai: { provenance } })`, EU AI
// Act Art. 50): `ctx.storeImage` writes the IPTC digital source type into a
// generated image's XMP and a signed C2PA manifest beside it (`ctx.storeMedia`
// does for a video or a sound), and keeps it in
// the backend component's storage as its owner's, with a record of what made
// it: the quota counts it, an export lists it and an erasure deletes it, as
// it does an upload `storage.claim` kept. The manifest is written and signed
// here, in the step's own runtime, with Web Crypto (src/convex/ai/provenance).

/** `defineBackend({ ai: { provenance } })`: `true` for the defaults, or how each file is marked. */
export type ProvenanceConfig = boolean | {
  /** The generator name each manifest shows: your app's name. Default: `SITE_URL`'s host. */
  name?: string
  /**
   * The time-stamping authority (RFC 3161) that says when each manifest was
   * signed, so it stays valid once your certificate expires: its URL, or
   * `false` for none. It gets a hash of the signature, never the file.
   * Default: DigiCert's public one, on a deployment in the cloud.
   */
  timestamp?: string | false
  /**
   * Puts an invisible watermark into each image, video or sound before it is
   * signed: the second mark the EU's code of practice asks for, which a
   * screenshot keeps. Answer the whole file. Not called for a file that came
   * with content credentials of its own. When it fails, the file is stored
   * without the watermark, and the log says so.
   */
  watermark?: Watermark
}

/** What made a result: the models its calls went to, when it finished, and the ids of its inputs. */
export interface JobProvenance {
  models: string[]
  finishedAt: number
  /** Ids of your own rows and files it was made from, never their content. */
  inputs: string[]
}

/** A generated image, as `ctx.storeImage` takes it: the AI SDK's generated file, a `Blob`, or its bytes. */
export type GeneratedImage = Blob | Uint8Array | { uint8Array: Uint8Array, mediaType?: string }

/** What `ctx.storeImage` records beside the image. */
export interface StoreImageOptions {
  /** Ids of your own rows and files the image was made from: recorded, never read. */
  inputs?: string[]
  /**
   * The IPTC digital source type: `generated` (`trainedAlgorithmicMedia`,
   * the default) for an image a model made, `composite`
   * (`compositeWithTrainedAlgorithmicMedia`) for a photo a model edited in part.
   */
  sourceType?: 'generated' | 'composite'
  /**
   * The model the manifest names as the image's generator. Default: the
   * image model this run called last (`ctx.image()`), else the last model it
   * called, so a caption or a vision check after the image never signs it.
   */
  model?: string
}

/** `ctx.storeImage` in a job step or a metered action. */
export interface ImageStoreContext {
  /**
   * Store an image a model made, with its content credentials: the IPTC
   * source type in its XMP, a C2PA manifest signed with
   * `PROVENANCE_PRIVATE_KEY`, and a provenance record of the models, the
   * time and `inputs`. The image is kept in the `backend` component's
   * storage as the job's owner's (the run's billing entity in a metered
   * action), like an upload `storage.claim` kept: counted in the quota,
   * listed in the owner's export and deleted with it. Throws when the
   * owner was erased while the image was made. Resolves with its id there, typed as a storage id: read its URL through `storage.fileUrl`,
   * `storage.signedUrl` or `getFileUrl`, never `ctx.storage.getUrl`, and
   * delete it with `storage.release`.
   */
  storeImage: (file: GeneratedImage, options?: StoreImageOptions) => Promise<GenericId<'_storage'>>
}

/** A generated video or audio file, as `ctx.storeMedia` takes it: the AI SDK's generated file, a `Blob`, or its bytes. */
export type GeneratedMedia = GeneratedImage

/** `ctx.storeMedia` in a job step. */
export interface MediaStoreContext {
  /**
   * Store a video or an audio file a model made (`ctx.video()`,
   * `ctx.speech()`), with a provenance record of the models, the time and
   * `inputs`. Like `ctx.storeImage`, it is kept in the `backend` component's
   * storage as the job's owner's: counted in the quota, listed in the
   * owner's export and deleted with it. With `ai: { provenance }` on, an
   * MP4, MOV, M4A, MP3 or WAV up to 12 MB also carries the content
   * credentials `ctx.storeImage` writes; any other file is kept as the
   * model made it, and the log says so. Resolves with its id there, read
   * through `storage.fileUrl`, `storage.signedUrl` or
   * `getFileUrl`, and deleted with `storage.release`.
   */
  storeMedia: (file: GeneratedMedia, options?: Pick<StoreImageOptions, 'inputs'>) => Promise<GenericId<'_storage'>>
}

/** What a generated file's owner record and provenance row are written with. */
type StoreRecord = { contentType?: string, jobId?: string, owner?: string, userId?: string, models: string[], inputs: string[], sourceType: keyof typeof DIGITAL_SOURCE_TYPES, manifest?: string }

/** The backend component's provenance rows, as the AI rails reach them. */
export interface ProvenanceRefs {
  storeGeneratedImage: FunctionReference<'action', 'internal', StoreRecord & { bytes: ArrayBuffer }, string>
  generatedUpload: FunctionReference<'mutation', 'internal', { size: number, contentType: string }, { url: string, method: 'POST' | 'PUT', headers: Record<string, string>, uploadId?: string }>
  keepGeneratedUpload: FunctionReference<'action', 'internal', StoreRecord & { storageId?: string, uploadId?: string, size: number, sha256: string }, string>
  getProvenance: FunctionReference<'query', 'internal', { storageId: string }, JobProvenance | null>
  jobProvenanceInputs: FunctionReference<'query', 'internal', { jobId: string }, string[]>
}

/** The longest id `inputs` takes, and the most of them. */
const MAX_INPUT_LENGTH = 200
const MAX_INPUTS = 50

/** What the app set, `true` being nothing. */
const optionsOf = (config: ProvenanceConfig): Exclude<ProvenanceConfig, boolean> => typeof config === 'object' ? config : {}

/** The generator name a manifest shows: `provenance.name`, else the app's host. */
function generatorName(config: ProvenanceConfig): string {
  const name = optionsOf(config).name?.trim()
  if (name) return name
  try {
    return new URL(process.env.SITE_URL ?? '').host || 'nuxt-backend'
  }
  catch {
    return 'nuxt-backend'
  }
}

/** The credentials, read once per isolate for each value of the two variables. */
let cached: { source: string, credentials: Promise<SigningCredentials | CredentialsProblem> } | undefined
function signingCredentials(): Promise<SigningCredentials | CredentialsProblem> {
  const key = process.env.PROVENANCE_PRIVATE_KEY
  const certificate = process.env.PROVENANCE_CERTIFICATE
  const source = `${key ?? ''}\u0000${certificate ?? ''}`
  if (cached?.source !== source) cached = { source, credentials: readCredentials(key, certificate) }
  return cached.credentials
}

const PROBLEMS: Record<CredentialsProblem, string> = {
  missing: 'PROVENANCE_PRIVATE_KEY and PROVENANCE_CERTIFICATE are not both set on the deployment',
  unreadable: 'PROVENANCE_PRIVATE_KEY is no PKCS #8 PEM key, or PROVENANCE_CERTIFICATE no PEM certificate',
  unsupported: 'PROVENANCE_PRIVATE_KEY is neither a P-256, a P-384 nor an RSA key',
  mismatch: 'PROVENANCE_PRIVATE_KEY does not match the first certificate of PROVENANCE_CERTIFICATE',
}

function checkedInputs(inputs: unknown, call: 'storeImage' | 'storeMedia'): string[] {
  if (inputs === undefined) return []
  if (!Array.isArray(inputs) || inputs.length > MAX_INPUTS || !inputs.every(input => typeof input === 'string' && input.length > 0 && input.length <= MAX_INPUT_LENGTH)) {
    throw new TypeError(`[nuxt-backend] ctx.${call}: \`inputs\` is a list of up to ${MAX_INPUTS} ids of your own rows and files.`)
  }
  return inputs as string[]
}

async function bytesOf(file: GeneratedImage, call: 'storeImage' | 'storeMedia'): Promise<Uint8Array> {
  if (file instanceof Uint8Array) return file
  if (file instanceof Blob) return new Uint8Array(await file.arrayBuffer())
  if (file && file.uint8Array instanceof Uint8Array) return file.uint8Array
  throw new TypeError(`[nuxt-backend] ctx.${call} takes the file the AI SDK returned, a Blob, or its bytes.`)
}

/** Who and what an image store records: its job, or its billing entity and member, and the models its run called. */
export interface ImageStoreScope {
  jobId?: string
  owner?: string
  userId?: string
  /** The calls the run made so far: the models that made the image. */
  calls: readonly ModelCall[]
  /** The model the step or action names, for a run that made no call through `ctx.model()`. */
  model?: string
}

/** What a file is marked with: the generator's name, the model that made it, and the IPTC source type. */
interface MarkFacts { generator: string, model?: string, sourceType: keyof typeof DIGITAL_SOURCE_TYPES }

/** How a store marks its files: with what the app set, in the run's context. */
interface Marking { ctx: StoreCtx, config: ProvenanceConfig, facts: MarkFacts }

/** The file with the source type in its XMP, or as it is when its metadata takes no more: the model was paid for, so its store never fails here. */
function markSource(writer: FormatWriter, bytes: Uint8Array, sourceType: string, what: string): Uint8Array {
  try {
    return writer.addSourceType(bytes, sourceType)
  }
  catch (error) {
    const message = `A generated ${what} was stored without the IPTC source type: its metadata could not take it. Its provenance record was written.`
    if (firstTime(message)) logBackend('warn', 'ai.provenance_skipped', message, error)
    return bytes
  }
}

/** Whether a file carries credentials already. One whose structure can't be read says no, and the writes after it answer for that. */
function hasManifest(writer: FormatWriter, bytes: Uint8Array): boolean {
  try {
    return writer.hasManifest(bytes)
  }
  catch {
    return false
  }
}

/**
 * The file with its credentials: the source type in its XMP, and a signed
 * manifest when the deployment has a key. One that carries credentials of
 * its own is kept as it is.
 */
async function marked(writer: FormatWriter, bytes: Uint8Array, { config, facts }: Marking, { what, format }: { what: string, format: string }): Promise<{ bytes: Uint8Array, manifest?: string }> {
  if (hasManifest(writer, bytes)) {
    const message = `A generated ${format} carried content credentials of its own (the model's), which were kept as they are: a second manifest would break their hash. Its provenance record was written.`
    if (firstTime(message)) logBackend('warn', 'ai.provenance_skipped', message)
    return { bytes }
  }
  const sourceType = DIGITAL_SOURCE_TYPES[facts.sourceType]
  const sourced = markSource(writer, bytes, sourceType, what)
  // Credentials that cannot be read store the file unsigned, never fail its store: the model was paid for.
  const credentials = await signingCredentials().catch((): CredentialsProblem => 'unreadable')
  if (typeof credentials === 'string') {
    const message = `Generated ${what}s are stored with the IPTC source type only, no signed manifest: ${PROBLEMS[credentials]}. Run \`npx nuxt-backend env push\` to generate them.`
    if (firstTime(message)) logBackend('warn', 'ai.provenance_unsigned', message)
    return { bytes: sourced }
  }
  try {
    const signed = await writeManifest(sourced, writer, { generator: facts.generator, model: facts.model, when: new Date(), sourceType }, credentials, stamperOf(optionsOf(config).timestamp))
    return { bytes: signed.bytes, manifest: signed.label }
  }
  catch (error) {
    const message = `A generated ${what} could not be signed, and was stored with the IPTC source type only.`
    if (firstTime(message)) logBackend('warn', 'ai.provenance_unsigned', message, error)
    return { bytes: sourced }
  }
}

/** The file with the app's watermark, unless it came with credentials of its own, which a change would break. */
async function watermarked(writer: FormatWriter | null | undefined, bytes: Uint8Array, type: string | null | undefined, { ctx, config, facts }: Marking): Promise<Uint8Array> {
  // An SVG and an unknown file hold no pixels to mark.
  if (!type || type === 'image/svg+xml' || (writer && hasManifest(writer, bytes))) return bytes
  return withWatermark(ctx, optionsOf(config).watermark, { bytes, type, ...(facts.model ? { model: facts.model } : {}) }, sniffContentType)
}

/**
 * The image with its credentials, and the type it is kept with. A format
 * C2PA writing here does not take is kept as it is. The type is read from
 * the bytes, never taken from the model's word: a file that is no raster
 * image (an SVG can carry script) is stored with none, so a browser
 * downloads it and never opens it as a page.
 */
async function markedImage(file: Uint8Array, marking: Marking): Promise<{ bytes: Uint8Array, type?: string, manifest?: string }> {
  const came = sniffFormat(file)
  const bytes = await watermarked(came ? FORMAT_WRITERS[came] : null, file, came ?? sniffContentType(file), marking)
  const format = sniffFormat(bytes)
  if (format) return { ...await marked(FORMAT_WRITERS[format], bytes, marking, { what: 'image', format }), type: format }
  const type = sniffContentType(bytes)
  const message = `A generated ${type ?? 'file of an unknown type'} was stored without content credentials: JPEG, PNG and WebP carry them. Its provenance record was written.`
  if (firstTime(message)) logBackend('warn', 'ai.provenance_skipped', message)
  return { bytes, ...(isRasterImage(type) ? { type: type! } : {}) }
}

/** The largest video or sound a mark is written into: the file, its marked copy and the step's own memory share a function's 64 MiB. */
const MAX_MARKED_MEDIA_BYTES = 12 * 1024 * 1024

/** The video or sound with its credentials. A format that takes none, or a file too large to rewrite in a function's memory, is kept as it is. */
async function markedMedia(file: Uint8Array, type: string | undefined, marking: Marking): Promise<{ bytes: Uint8Array, manifest?: string }> {
  const what = type?.startsWith('video/') ? 'video' : 'sound'
  const bytes = await watermarked(mediaWriterOf(file), file, type, marking)
  const writer = mediaWriterOf(bytes)
  if (writer && bytes.length <= MAX_MARKED_MEDIA_BYTES) return await marked(writer, bytes, marking, { what, format: type ?? what })
  const message = writer
    ? `A generated ${what} over ${MAX_MARKED_MEDIA_BYTES / 1024 / 1024} MB was stored without content credentials: a function has no memory to rewrite it. Its provenance record was written.`
    : `A generated ${type ?? 'sound of an unknown type'} was stored without content credentials: MP4, MOV, M4A, MP3 and WAV carry them. Its provenance record was written.`
  if (firstTime(message)) logBackend('warn', 'ai.provenance_skipped', message)
  return { bytes }
}

/** What a store runs with: any action's context. */
type StoreCtx = Pick<GenericActionCtx<GenericDataModel>, 'runAction' | 'runMutation'>

/** `ctx.storeImage` for one run: a job step's attempt or a metered action's call. */
export function imageStore(ctx: StoreCtx, config: ProvenanceConfig | undefined, rows: ProvenanceRefs, scope: ImageStoreScope): ImageStoreContext['storeImage'] {
  return async (file, options = {}) => {
    if (!config) throw new TypeError('[nuxt-backend] ctx.storeImage writes content credentials: turn them on with defineBackend({ ai: { provenance: true } }), or store the file with ctx.storage.store.')
    const inputs = checkedInputs(options.inputs, 'storeImage')
    if (options.sourceType !== undefined && options.sourceType !== 'generated' && options.sourceType !== 'composite') {
      throw new TypeError('[nuxt-backend] ctx.storeImage: `sourceType` is \'generated\' or \'composite\'.')
    }
    const sourceType = options.sourceType === 'composite' ? 'compositeWithTrainedAlgorithmicMedia' : 'trainedAlgorithmicMedia'
    const bytes = await bytesOf(file, 'storeImage')
    const models = modelsOf(scope)
    // The generator: the model the call names, else the last image model called, else the last model called.
    const imageModel = scope.calls.filter(call => call.state === 'finished' && call.kind === 'image').at(-1)?.model
    const generator = options.model ?? imageModel ?? models.at(-1)
    const stored = await markedImage(bytes, { ctx, config, facts: { generator: generatorName(config), model: generator, sourceType } })
    return await keepBytes(ctx, rows, stored.bytes, {
      ...(stored.type ? { contentType: stored.type } : {}),
      ...whose(scope),
      models,
      inputs,
      sourceType,
      ...(stored.manifest ? { manifest: stored.manifest } : {}),
    })
  }
}

/** `ctx.storeMedia` for one job step's attempt. */
export function mediaStore(ctx: StoreCtx, config: ProvenanceConfig | undefined, rows: ProvenanceRefs, scope: ImageStoreScope): MediaStoreContext['storeMedia'] {
  return async (file, options = {}) => {
    const inputs = checkedInputs(options.inputs, 'storeMedia')
    const bytes = await bytesOf(file, 'storeMedia')
    const contentType = mediaTypeOf(bytes, file)
    const models = modelsOf(scope)
    // The generator: the last model called that makes this kind of file, else the last one called.
    const kind = contentType?.startsWith('video/') ? 'video' : 'speech'
    const model = scope.calls.filter(call => call.state === 'finished' && call.kind === kind).at(-1)?.model ?? models.at(-1)
    const sourceType = 'trainedAlgorithmicMedia'
    const stored = config ? await markedMedia(bytes, contentType, { ctx, config, facts: { generator: generatorName(config), model, sourceType } }) : { bytes, manifest: undefined }
    return await keepBytes(ctx, rows, stored.bytes, {
      ...(contentType ? { contentType } : {}),
      ...whose(scope),
      models,
      inputs,
      sourceType,
      ...(stored.manifest ? { manifest: stored.manifest } : {}),
    })
  }
}

/**
 * The type a video or an audio file is kept with: read from its bytes, else
 * the one the model gave it, when that names audio or video (a raw format
 * such as PCM has no signature to read). Any other file is refused: a page or
 * a drawing with script in it would open on the deployment's own origin.
 */
function mediaTypeOf(bytes: Uint8Array, file: GeneratedMedia): string | undefined {
  const isMedia = (type: string | null | undefined): type is string => typeof type === 'string' && /^(?:audio|video)\/[\w.+-]+$/.test(type)
  const type = sniffContentType(bytes)
  if (isMedia(type)) return type
  if (type) throw new TypeError(`[nuxt-backend] ctx.storeMedia keeps video and audio, and this file is ${type}: store an image with ctx.storeImage, and any other file with ctx.storage.store.`)
  const named = file instanceof Blob ? file.type : file instanceof Uint8Array ? undefined : file.mediaType
  return isMedia(named) ? named : undefined
}

/** The models a run's calls went to, else the one its step or action names. */
function modelsOf(scope: ImageStoreScope): string[] {
  const called = [...new Set(scope.calls.filter(call => call.state === 'finished').map(call => call.model))]
  return called.length > 0 ? called : scope.model ? [scope.model] : []
}

/** Whose a stored file is: its job's, or its billing entity's and the member's who ran it. */
const whose = ({ jobId, owner, userId }: ImageStoreScope): Pick<StoreRecord, 'jobId' | 'owner' | 'userId'> =>
  ({ ...(jobId ? { jobId } : {}), ...(owner ? { owner } : {}), ...(userId ? { userId } : {}) })

/** The most bytes handed to the component as a function's argument, which takes 16 MiB in all: a larger file goes to an upload URL. */
const MAX_ARGUMENT_BYTES = 8 * 1024 * 1024

/**
 * Keep a generated file in the component's storage with its owner record.
 * The component's action stores the bytes, and only the id reaches its
 * owner-record mutation. A larger file, a video above all, is sent to an
 * upload URL first: the storage bucket's when there is one.
 */
async function keepBytes(ctx: StoreCtx, rows: ProvenanceRefs, bytes: Uint8Array, record: StoreRecord): Promise<GenericId<'_storage'>> {
  if (bytes.byteLength <= MAX_ARGUMENT_BYTES) {
    return await ctx.runAction(rows.storeGeneratedImage, { bytes: bufferOf(bytes), ...record }) as GenericId<'_storage'>
  }
  const { url, method, headers, uploadId } = await ctx.runMutation(rows.generatedUpload, { size: bytes.byteLength, contentType: record.contentType ?? 'application/octet-stream' })
  // fallow-ignore-next-line security-sinks -- url is a one-time upload URL the deployment just made for its own storage or its own bucket, never a request's
  const response = await fetch(url, { method, headers, body: bytes as BodyInit })
  if (!response.ok) throw Object.assign(new Error(`[nuxt-backend] A generated file could not be stored: the ${uploadId ? 'storage bucket' : 'deployment\'s storage'} answered ${response.status}.`), { isRetryable: true })
  const sent = uploadId ? { uploadId } : { storageId: (await response.json() as { storageId: string }).storageId }
  const sha256 = toHex(await crypto.subtle.digest('SHA-256', bytes as BufferSource))
  return await ctx.runAction(rows.keepGeneratedUpload, { ...sent, size: bytes.byteLength, sha256, ...record }) as GenericId<'_storage'>
}

/** The bytes as an ArrayBuffer of their own, as a function argument takes them. */
function bufferOf(bytes: Uint8Array): ArrayBuffer {
  return bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength ? bytes.buffer as ArrayBuffer : bytes.slice().buffer as ArrayBuffer
}

/** `ai.provenanceOf`: what made a stored file, or `null` when nothing recorded it. */
export function provenanceReader(rows: ProvenanceRefs) {
  return (ctx: { runQuery: GenericActionCtx<GenericDataModel>['runQuery'] }, storageId: string): Promise<JobProvenance | null> =>
    ctx.runQuery(rows.getProvenance, { storageId })
}
