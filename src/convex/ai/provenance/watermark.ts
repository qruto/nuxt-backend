import type { GenericActionCtx, GenericDataModel } from 'convex/server'
import { firstTime } from './first-time.js'
import { logBackend } from '../../core/log.js'

// The second mark: an imperceptible watermark in the picture or the sound
// itself, which a screenshot keeps and signed metadata doesn't. The package
// draws none of its own. It knows the models that put one in, runs the app's
// `ai.provenance.watermark`, and says when a file has neither.

/** A generated file, as `ai.provenance.watermark` gets it. */
export interface WatermarkInput {
  bytes: Uint8Array
  /** Its content type, read from its bytes, such as `image/png`. */
  type: string
  /** The model that made it, when the run says one. */
  model?: string
}

/** What a hook reaches: enough to run a Node.js action of the app's, where a native or an ONNX watermark runs. */
export type WatermarkCtx = Pick<GenericActionCtx<GenericDataModel>, 'runAction' | 'runMutation'>

/** Puts an invisible watermark into a generated file, and answers the file with it: the same kind of file, whole. */
export type Watermark = (ctx: WatermarkCtx, file: WatermarkInput) => Promise<Uint8Array>

/**
 * The models whose maker says that every file its API answers carries a
 * watermark: Google's images, videos and music, and OpenAI's images and
 * speech, SynthID; ElevenLabs' speech, its own. OpenAI leaves out the image
 * models it is about to retire. Read 2026-12-31.
 */
const WATERMARKED: readonly RegExp[] = [
  /^google\/(?:gemini-.*image|imagen-|veo-|lyria-)/,
  /^openai\/(?:chatgpt-image|gpt-image-(?!1(?:$|[.-])))/,
  /^openai\/.*tts/,
  /^elevenlabs\//,
]

/** Whether the model that made a file puts a watermark in by itself. */
export const watermarksItself = (model: string | undefined): boolean => model !== undefined && WATERMARKED.some(pattern => pattern.test(model))

/** A file's kind: `image`, `video` or `audio`. */
const kindOf = (type: string | null | undefined) => type?.split('/')[0]

/**
 * The file with the app's watermark in it, or as it is: no hook, or one that
 * failed, never fails a store, as the model was paid for. A file left with
 * one mark only is logged.
 */
export async function withWatermark(ctx: WatermarkCtx, watermark: Watermark | undefined, file: WatermarkInput, typeOf: (bytes: Uint8Array) => string | null | undefined): Promise<Uint8Array> {
  if (!watermark) {
    if (!watermarksItself(file.model)) {
      const message = `A file made by ${file.model ?? 'an unnamed model'} has no invisible watermark, as far as the package knows: its signed metadata is its only mark, and a screenshot loses it. Add one with defineBackend({ ai: { provenance: { watermark } } }), or use a model that puts one in.`
      if (firstTime(message)) logBackend('warn', 'ai.provenance_single_layer', message)
    }
    return file.bytes
  }
  try {
    const marked = await watermark(ctx, file)
    if (!(marked instanceof Uint8Array) || kindOf(typeOf(marked)) !== kindOf(typeOf(file.bytes))) throw new TypeError(`[nuxt-backend] ai.provenance.watermark answered no ${kindOf(file.type)}: return the whole file, as a Uint8Array.`)
    return marked
  }
  catch (error) {
    const message = 'ai.provenance.watermark failed: a generated file was stored without the watermark.'
    if (firstTime(message)) logBackend('warn', 'ai.provenance_single_layer', message, error)
    return file.bytes
  }
}
