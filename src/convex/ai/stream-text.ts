import type { AiContext } from './context.js'
import type { RunCtx } from './config.js'

/** How often a stream's text is saved while it is written, in ms: a page that follows it sees a few steps a second, not one a token. */
const SAVE_EVERY_MS = 500

/** The most characters one saved piece holds, a pair of surrogates counted as one and never split. */
const PIECE = /[\s\S]{1,1000}/gu

/**
 * One stream's text on its way out: `append` hands it to the page that
 * opened the stream, and saves it a piece at a time for everyone who reads
 * it later. The page comes second: one that closes, or reads slowly, holds
 * nothing up, and the text is saved all the same.
 */
export function streamText(ctx: RunCtx, requests: AiContext['requests'], streamId: string) {
  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>()
  const page = writable.getWriter()
  const encoder = new TextEncoder()
  const ignore = () => {}
  let unsaved = ''
  let order = 0
  let savedAt = 0
  let saving = Promise.resolve()

  const savePieces = async (): Promise<void> => {
    // Half of a pair the model sent in two is no text the database takes.
    const pieces = unsaved.replace(/\p{Surrogate}/gu, '\uFFFD').match(PIECE) ?? []
    unsaved = ''
    for (const text of pieces) await ctx.runMutation(requests.appendText, { streamId, order: order++, text })
  }

  /** Save what is not saved yet, after what is being saved: the text keeps its order for a handler that doesn't wait for `append` too. */
  const save = (): Promise<void> => {
    savedAt = Date.now()
    saving = saving.then(savePieces)
    return saving
  }

  return {
    readable,
    save,
    append: (text: string): Promise<void> => {
      page.write(encoder.encode(text)).catch(ignore)
      unsaved += text
      if (Date.now() - savedAt < SAVE_EVERY_MS && unsaved.length < 1000) return Promise.resolve()
      const saved = save()
      // A handler that doesn't wait learns of a failed save from the last one, not from a rejection nobody handles.
      saved.catch(ignore)
      return saved
    },
    /** End the page's response: the last thing a run does. */
    close: () => void page.close().catch(ignore),
  }
}
