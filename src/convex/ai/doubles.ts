import type { EmbeddingModel, ImageModel, LanguageModel } from 'ai'
import type { ProviderRequest } from './moderation-providers.js'

/**
 * The doubles `nuxt-backend/test` installs, kept in one place: a model for
 * a `provider/model` id, an embedding model, an image model, and the
 * moderation providers' answers. The AI routes ask for one only once every
 * gateway and key has passed, and nothing the package ships but the test
 * kit installs any, so an app's deployment never reaches one. (The Panels
 * template installs models of its own, which answer on a developer's local
 * deployment alone: templates/panels/backend/sampleModels.ts.)
 *
 * They live on `globalThis` under one symbol, so the test kit and the
 * component's modules share them when a bundler loads the package twice:
 * the kit through `nuxt-backend/test`, the modules through convex-test's
 * glob.
 */
export interface TestDoubles {
  /** The language model for an id. */
  model?: (id: string) => Exclude<LanguageModel, string>
  /** The embedding model for an id, of the knowledge store's dimension. */
  embedding?: (id: string, dimension: number) => Exclude<EmbeddingModel, string>
  /** The image model for an id (`ctx.image()` in a job step). */
  image?: (id: string) => Extract<Exclude<ImageModel, string>, { specificationVersion: 'v4' }>
  /** A moderation provider's answer to a request, as its JSON. */
  moderation?: (provider: string, request: ProviderRequest) => unknown
}

const DOUBLES = Symbol.for('nuxt-backend.testDoubles')

/** The doubles installed in this process: none on an app's deployment. */
export function testDoubles(): Readonly<TestDoubles> {
  return ((globalThis as Record<symbol, unknown>)[DOUBLES] as TestDoubles | undefined) ?? {}
}

/** Install doubles over the ones before; a key set to `undefined` removes that double. */
export function installTestDoubles(doubles: TestDoubles): void {
  ;(globalThis as Record<symbol, unknown>)[DOUBLES] = { ...testDoubles(), ...doubles }
}
