import type { ImageModel } from 'ai'
import { backendError } from '../core/errors.js'
import { type LoadedModel, loadedOnce, recordedCall } from './generation-call.js'
import { type GatewayLoaders, loadRoute, type ModelCall, type ModelRoute, type ModelRouting, refusalRouting, routeId } from './models.js'
import { testDoubles } from './doubles.js'

// Where an image model goes (`ctx.image()` in a job step): the same route as
// a language model's id, through its `defineBackend({ ai: { routes } })` order or
// `defineBackend({ ai: { gateway } })`'s, then the mock `nuxt-backend/test` installs,
// else a refusal. A model object of your own is called as it is. Each call
// is recorded like a language model's: its cost, its tokens, and the model,
// so the job's price report, the Costs tab, the spend limit and the image's
// provenance all count it.

/** An image model: a `provider/model` id from the gateway's list, or an AI SDK image model object. */
export type AiImageModel = string | Exclude<ImageModel, string>

type ImageModelObject = Extract<Exclude<ImageModel, string>, { specificationVersion: 'v4' }>

type Env = Readonly<Record<string, string | undefined>>

const runtimeEnv = (): Env => (typeof process === 'undefined' ? {} : process.env)

/** The id an image model is known by. */
function imageModelId(model: AiImageModel): string {
  return typeof model === 'string' ? model : model.modelId
}

/** Where an image id goes on this deployment: the language models' resolver, the test's mock last. */
export function routeImage(id: string, routing: ModelRouting, env: Env = runtimeEnv()): ModelRoute<ImageModelObject> {
  return routeId(id, env, routing, model => testDoubles().image?.(model))
}

/** How an image model loads from each gateway. */
const IMAGE_LOADERS: GatewayLoaders<ImageModelObject> = {
  convex: (provider, id) => provider.convexGateway.imageModel(id) as ImageModelObject,
  vercel: (gateway, id) => gateway.image(id) as ImageModelObject,
}

/**
 * Where an image edit goes: a call with input images (`files`) or a
 * `mask`. The Convex AI Gateway does not support editing, so an edit takes
 * the Vercel AI Gateway alone, where the id's order names it, and is refused
 * where it does not, before any call.
 */
function loadEdit(id: string, routing: ModelRouting): Promise<LoadedModel<ImageModelObject>> {
  if (!refusalRouting(id, routing).gateways.includes('vercel')) {
    throw backendError('unavailable', { service: 'ai', reason: 'not_configured' }, `[nuxt-backend] ${id}: an image edit (input images or a mask) goes through the Vercel AI Gateway, since the Convex AI Gateway does not support image editing, and this model's order names no 'vercel'. Add it for the model: defineBackend({ ai: { routes: { '${id}': 'vercel' } } }), with AI_GATEWAY_API_KEY set.`)
  }
  return loadRoute(routeImage(id, { ...routing, routes: { ...routing.routes, [id]: ['vercel'] } }), IMAGE_LOADERS)
}

/**
 * The image model a job step calls (`ctx.image()`): handed over at once and
 * loaded on its first call, recording each call's cost and tokens into
 * `calls`, and pinned to the routing's region on the gateway's route. Every
 * call gets the step's deadline beside any signal of its own. An edit
 * (`files` or a `mask`) goes through the Vercel AI Gateway alone.
 */
export function meteredImageModel(model: AiImageModel, calls: ModelCall[], options: { routing: ModelRouting, signal?: AbortSignal }): ImageModelObject {
  const { routing, signal } = options
  const id = imageModelId(model)
  const own = typeof model === 'string' ? undefined : { model: model as ImageModelObject, pinned: false }
  const draw = loadedOnce(async () => own ?? await loadRoute(routeImage(id, routing), IMAGE_LOADERS))
  const edit = loadedOnce(async () => own ?? await loadEdit(id, routing))
  return {
    specificationVersion: 'v4',
    provider: typeof model === 'string' ? 'gateway' : model.provider,
    modelId: id,
    maxImagesPerCall: 1,
    doGenerate: callOptions => recordedCall(
      { kind: 'image', id, calls, routing, signal },
      callOptions.files?.length || callOptions.mask ? edit : draw,
      callOptions,
      (base, call) => base.doGenerate(call),
      ({ images, usage }) => ({ any: images.length > 0, input: usage?.inputTokens, output: usage?.outputTokens }),
    ),
  }
}
