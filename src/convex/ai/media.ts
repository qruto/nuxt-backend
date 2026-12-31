import type { experimental_generateVideo, SpeechModel, TranscriptionModel } from 'ai'
import { testDoubles } from './doubles.js'
import { type GenerationRun, type LoadedModel, loadedOnce, recordedCall, startedCall } from './generation-call.js'
import { type GatewayLoaders, loadRoute, mediaRouting, type ModelCall, type ModelRouting, routeId, stepSignal } from './models.js'

// Where a video, a speech and a transcription model go (`ctx.video()`,
// `ctx.speech()`, `ctx.transcription()` in a job step): the same route as a
// language model's id, through its `defineBackend({ ai: { routes } })` order
// or `defineBackend({ ai: { gateway } })`'s, then the mock
// `nuxt-backend/test` installs, else a refusal. A model object of your own,
// with your provider's key, is called as it is.

type V4<Model> = Extract<Exclude<Model, string>, { specificationVersion: 'v4' }>

/** The AI SDK's video model object. */
export type VideoModelObject = V4<Parameters<typeof experimental_generateVideo>[0]['model']>
/** The AI SDK's text-to-speech model object. */
export type SpeechModelObject = V4<SpeechModel>
/** The AI SDK's speech-to-text model object. */
export type TranscriptionModelObject = V4<TranscriptionModel>

/** A video model: a `provider/model` id from the gateway's list, or an AI SDK video model object. */
export type AiVideoModel = string | Exclude<Parameters<typeof experimental_generateVideo>[0]['model'], string>
/** A text-to-speech model: a `provider/model` id from the gateway's list, or an AI SDK speech model object. */
export type AiSpeechModel = string | Exclude<SpeechModel, string>
/** A speech-to-text model: a `provider/model` id from the gateway's list, or an AI SDK transcription model object. */
export type AiTranscriptionModel = string | Exclude<TranscriptionModel, string>

/** What each of these models is made with: the routing its id goes through, and the step's deadline. */
interface MediaOptions { routing: ModelRouting, signal?: AbortSignal }

const VIDEO_LOADERS: GatewayLoaders<VideoModelObject> = {
  convex: (provider, id) => provider.convexGateway.videoModel(id) as VideoModelObject,
  vercel: (gateway, id) => gateway.videoModel(id) as VideoModelObject,
}

const SPEECH_LOADERS: GatewayLoaders<SpeechModelObject> = {
  convex: (provider, id) => provider.convexGateway.speechModel(id) as SpeechModelObject,
  vercel: (gateway, id) => gateway.speechModel(id) as SpeechModelObject,
}

const TRANSCRIPTION_LOADERS: GatewayLoaders<TranscriptionModelObject> = {
  convex: (provider, id) => provider.convexGateway.transcriptionModel(id) as TranscriptionModelObject,
  vercel: (gateway, id) => gateway.transcriptionModel(id) as TranscriptionModelObject,
}

const runtimeEnv = (): Readonly<Record<string, string | undefined>> => (typeof process === 'undefined' ? {} : process.env)

/** What a model of any kind says of itself, and how it loads: an id through its route, an object as it is. */
function modelOf<M extends { modelId: string, provider: string }>(
  kind: GenerationRun['kind'],
  model: string | { modelId: string, provider: string },
  calls: ModelCall[],
  { routing, signal }: MediaOptions,
  loaders: GatewayLoaders<M>,
  double: (id: string) => M | undefined,
): { run: GenerationRun, load: () => Promise<LoadedModel<M>>, about: { specificationVersion: 'v4', provider: string, modelId: string } } {
  const id = typeof model === 'string' ? model : model.modelId
  return {
    run: { kind, id, calls, routing, signal },
    load: loadedOnce(async () => typeof model === 'string'
      ? await loadRoute(routeId(model, runtimeEnv(), mediaRouting(model, routing), double), loaders)
      : { model: model as M, pinned: false }),
    about: { specificationVersion: 'v4', provider: typeof model === 'string' ? 'gateway' : model.provider, modelId: id },
  }
}

/** The text-to-speech model a job step calls (`ctx.speech()`), each call recorded into `calls`. */
export function meteredSpeechModel(model: AiSpeechModel, calls: ModelCall[], options: MediaOptions): SpeechModelObject {
  const { run, load, about } = modelOf<SpeechModelObject>('speech', model, calls, options, SPEECH_LOADERS, id => testDoubles().speech?.(id))
  return {
    ...about,
    doGenerate: callOptions => recordedCall(run, load, callOptions, (base, call) => base.doGenerate(call), ({ audio, usage }) => ({ any: audio.length > 0, input: usage?.inputTokens, output: usage?.outputTokens })),
  }
}

/** The speech-to-text model a job step calls (`ctx.transcription()`), each call recorded into `calls`. An empty text is an answer: the recording holds no speech. */
export function meteredTranscriptionModel(model: AiTranscriptionModel, calls: ModelCall[], options: MediaOptions): TranscriptionModelObject {
  const { run, load, about } = modelOf<TranscriptionModelObject>('transcription', model, calls, options, TRANSCRIPTION_LOADERS, id => testDoubles().transcription?.(id))
  return {
    ...about,
    doGenerate: callOptions => recordedCall(run, load, callOptions, (base, call) => base.doGenerate(call), ({ text, usage }) => ({ any: typeof text === 'string', input: usage?.inputTokens, output: usage?.outputTokens })),
  }
}

/** The calls of a provider that hands back an operation and is asked for its video until it is ready. */
type StartedVideo = Required<Pick<VideoModelObject, 'doStart' | 'doStatus'>>

/** A provider's start and status calls, recorded as the one call they are: paid for from its start. */
function startedVideo(base: VideoModelObject & StartedVideo, run: GenerationRun): StartedVideo {
  const started = new Map<string, ReturnType<typeof startedCall>>()
  return {
    doStart: async (callOptions) => {
      const abortSignal = stepSignal(callOptions.abortSignal, run.signal)
      const result = await base.doStart({ ...callOptions, ...(abortSignal ? { abortSignal } : {}) })
      started.set(JSON.stringify(result.operation), startedCall(run))
      return result
    },
    doStatus: async (callOptions) => {
      const abortSignal = stepSignal(callOptions.abortSignal, run.signal)
      const result = await base.doStatus({ ...callOptions, ...(abortSignal ? { abortSignal } : {}) })
      const call = started.get(JSON.stringify(callOptions.operation))
      if (result.status === 'completed') call?.finish(result, { any: result.videos.length > 0 })
      if (result.status === 'error') call?.fail(result, new Error(result.error))
      return result
    },
  }
}

/**
 * The video model a job step calls (`ctx.video()`), each call recorded into
 * `calls`. An id waits for its video in one call. A model object of your own
 * keeps the way its provider works: one call, an operation the AI SDK asks
 * after until the video is ready, or both.
 */
export function meteredVideoModel(model: AiVideoModel, calls: ModelCall[], options: MediaOptions): VideoModelObject {
  const { run, load, about } = modelOf<VideoModelObject>('video', model, calls, options, VIDEO_LOADERS, id => testDoubles().video?.(id))
  const own = typeof model === 'string' ? undefined : model as VideoModelObject
  return {
    ...about,
    // Read before the call is made: a model that cannot load draws one at a
    // time here, so its refusal comes from the call, which records it.
    maxVideosPerCall: async ({ modelId }) => {
      const base = await load().then(loaded => loaded.model, () => undefined)
      const most = base?.maxVideosPerCall
      return typeof most === 'function' ? await most({ modelId }) : most
    },
    ...(own && !own.doGenerate
      ? {}
      : { doGenerate: callOptions => recordedCall(run, load, callOptions, (base, call) => base.doGenerate!(call), ({ videos }) => ({ any: videos.length > 0 })) } satisfies Pick<VideoModelObject, 'doGenerate'>),
    ...(own?.doStart && own.doStatus ? startedVideo(own as VideoModelObject & StartedVideo, run) : {}),
  }
}
