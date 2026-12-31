import { CONTENT_REFUSAL, emptiedForSafety, NOTHING_MADE } from './job-errors.js'
import { checkRegion, type ModelCall, type ModelRouting, pinProviderOptions, reportedUsd, stepSignal, uncountedUnless } from './models.js'

// One call to a model that makes something other than text (an image, a
// video, speech, a transcript), recorded as a language model's is: its cost,
// its tokens and the model, so the job's price report, the Costs tab, the
// spend limit and a stored file's provenance all count it.

/** What a call made, as its record names it. */
type GenerationKind = NonNullable<ModelCall['kind']>

/** A model a route loaded, and whether the region pin rides on its calls. */
export interface LoadedModel<M> { model: M, pinned: boolean }

/** What each call of one model is made with: where it is recorded, the routing's region and the step's deadline. */
export interface GenerationRun {
  kind: GenerationKind
  id: string
  calls: ModelCall[]
  routing: ModelRouting
  signal?: AbortSignal
}

/** The fields of a call's options the record touches, whatever the kind. */
interface CallOptions { abortSignal?: AbortSignal, providerOptions?: unknown }

/** What an answer of any kind may say of itself. */
interface Answer { providerMetadata?: unknown, isRetryable?: boolean, warnings?: readonly unknown[] }

/** What a call made: whether anything came back, and the tokens the provider counted, when it did. */
export interface Made { any: boolean, input?: unknown, output?: unknown }

const tokens = (count: unknown): number => (typeof count === 'number' ? count : 0)

/**
 * Why an error ended a call: the provider refused the content
 * (`moderation_blocked`, its safety system) with `content-filter`, so the job
 * fails as `content_blocked` at once; the model answered nothing
 * (`NoImageGeneratedError`) with `no-image`, an empty answer one more attempt
 * may fill; nothing for any other.
 */
function reasonOfError(kind: GenerationKind, error: unknown): Pick<ModelCall, 'finishReason'> {
  const code = (error as { code?: unknown } | null)?.code
  const text = error instanceof Error ? `${error.name} ${error.message} ${typeof code === 'string' ? code : ''}` : String(error)
  if (CONTENT_REFUSAL.test(text)) return { finishReason: 'content-filter' }
  return NOTHING_MADE.test(text) ? { finishReason: `no-${kind}` } : {}
}

/** A call that never answered, as the run records it. */
const refusedCall = ({ kind, id }: GenerationRun, error: unknown): ModelCall =>
  ({ model: id, kind, state: 'refused', usage: { model: id, input: 0, output: 0 }, error, ...reasonOfError(kind, error) })

/**
 * Why an answer holds nothing: refused by the provider's content filter when
 * it says no other try would fill it (`isRetryable: false`, as the Vercel AI
 * Gateway marks it), or gives a finish reason for safety
 * ({@link emptiedForSafety}); else an empty answer one more attempt may fill.
 */
const emptyReason = (kind: GenerationKind, answer: Answer): string =>
  answer.isRetryable === false || emptiedForSafety(answer) ? 'content-filter' : `no-${kind}`

/** A call that answered, as the run records it. */
const finishedCall = ({ kind, id }: GenerationRun, answer: Answer, made: Made): ModelCall => ({
  model: id,
  kind,
  state: 'finished',
  usd: reportedUsd(answer.providerMetadata),
  usage: { model: id, input: tokens(made.input), output: tokens(made.output) },
  ...uncountedUnless(made.input, made.output),
  finishReason: made.any ? 'stop' : emptyReason(kind, answer),
})

/**
 * Make one call and record how it ended: the model loaded on its first call,
 * the step's deadline beside any signal of the call's own, and the region
 * pin on a gateway that takes one.
 */
export async function recordedCall<M, Options extends CallOptions, Result extends Answer>(
  run: GenerationRun,
  load: () => Promise<LoadedModel<M>>,
  options: Options,
  call: (model: M, options: Options) => PromiseLike<Result>,
  made: (result: Result) => Made,
): Promise<Result> {
  try {
    const { model, pinned } = await load()
    const pin = pinned ? run.routing.region : undefined
    const signal = stepSignal(options.abortSignal, run.signal)
    const result = await call(model, {
      ...options,
      ...(signal ? { abortSignal: signal } : {}),
      ...(pin === undefined ? {} : { providerOptions: pinProviderOptions(options.providerOptions as Record<string, unknown> | undefined, pin) }),
    })
    checkRegion(run.id, result.providerMetadata, pin)
    run.calls.push(finishedCall(run, result, made(result)))
    return result
  }
  catch (error) {
    run.calls.push(refusedCall(run, error))
    throw error
  }
}

/**
 * A call whose work goes on after it answered (a video its provider makes
 * while it is asked for): recorded `open` once it started, since it is paid
 * for from then on, and settled when it says it finished or failed. One
 * never heard of again stays `open`: its cost was never reported.
 */
export function startedCall(run: GenerationRun): { finish: (answer: Answer, made: Made) => void, fail: (answer: Answer, error: unknown) => void } {
  const { kind, id } = run
  const record: ModelCall = { model: id, kind, state: 'open', usage: { model: id, input: 0, output: 0 } }
  run.calls.push(record)
  return {
    finish: (answer, made) => void Object.assign(record, finishedCall(run, answer, made)),
    fail: (answer, error) => void Object.assign(record, { state: 'failed', usd: reportedUsd(answer.providerMetadata), error, ...reasonOfError(kind, error) }),
  }
}

/** Load a model once, on its first use, and hand every later call the same one. */
export function loadedOnce<M>(load: () => Promise<LoadedModel<M>>): () => Promise<LoadedModel<M>> {
  let loaded: Promise<LoadedModel<M>> | undefined
  return () => (loaded ??= load())
}
