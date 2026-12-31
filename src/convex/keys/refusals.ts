import { ConvexError, type Value } from 'convex/values'
import { BACKEND_ERRORS, backendError, type BackendErrorCode, type BackendErrorData } from '../core/errors.js'

// What a program is told when a call of the app's endpoints is refused,
// whichever way it came in: over HTTP with an API key (`http.ts`), or as a
// tool of an AI assistant (`agents/tools.ts`).

/** A refusal, in a program's terms. */
export interface Refusal {
  /** A code of the package's catalog, or the app's own. */
  code: string
  status: number
  /** What went wrong, in words. */
  detail: string
  /** What else the code says: the field, the feature, how much is missing. */
  fields: Record<string, Value>
}

/** What a program reads for each code, when the refusal carries no sentence of its own: the `errors` labels speak to a person in the app. */
export type RefusalWords = Readonly<Record<BackendErrorCode, string>>

/** The words an API key's call reads. */
export const KEY_WORDS: RefusalWords = {
  unauthenticated: 'Send an API key that works, as `Authorization: Bearer <key>`.',
  forbidden: 'The key may not do this.',
  reauthentication_required: 'Only a person can do this, in the app.',
  no_workspace: 'The call needs a workspace.',
  not_found: 'There is nothing at this address.',
  rate_limited: 'Too many requests. Wait as long as `Retry-After` says, then try again.',
  insufficient_credits: 'The workspace does not have enough credits.',
  feature_required: 'The workspace\'s plan does not include this.',
  quota_exceeded: 'A limit of the workspace\'s plan or of this key is reached.',
  invalid_input: 'The request is not valid.',
  not_ready: 'This is not ready yet.',
  unavailable: 'A service this needs is not available. Try again later.',
}

/** The error that refuses a program's call, its sentence sent along: on a production deployment an error's own message goes to the log and no further. */
export function refuse<C extends BackendErrorCode>(code: C, data: Omit<BackendErrorData<C>, 'message'>, sentence: string): Error {
  return (backendError as (code: C, data: object, detail: string) => Error)(code, { ...data, message: sentence }, sentence)
}

/** A refusal of the package's catalog. */
export function refusal(code: BackendErrorCode, { message, ...fields }: Record<string, Value> = {}, words: RefusalWords = KEY_WORDS): Refusal {
  return {
    code,
    status: fields.field === 'Idempotency-Key' ? 422 : BACKEND_ERRORS[code].status,
    detail: typeof message === 'string' ? message : words[code],
    fields,
  }
}

const isObject = (data: Value): data is Record<string, Value> => typeof data === 'object' && data !== null && !Array.isArray(data) && !(data instanceof ArrayBuffer)

/** A `ConvexError` the app throws itself: a refusal in its words, its own code kept. */
function refusedByApp(data: Value): Refusal {
  const { code, message, ...fields } = isObject(data) ? data : { message: data }
  return { status: 400, code: typeof code === 'string' ? code : 'refused', detail: typeof message === 'string' ? message : 'The app refused this request.', fields }
}

/** A `ConvexError`, whichever copy of the class threw it. */
const errorData = (error: unknown): Value | undefined => error instanceof ConvexError || (typeof error === 'object' && error !== null && 'data' in error) ? (error as { data: Value }).data : undefined

/** The refusal an error is; `null` for a crash, which says nothing to whoever called. */
export function refusalOf(error: unknown, words: RefusalWords = KEY_WORDS): Refusal | null {
  const data = errorData(error)
  if (data === undefined) return null
  if (!isObject(data)) return refusedByApp(data)
  // The rate limiter's own refusal, thrown by a limit the app spends itself.
  if (data.kind === 'RateLimited') return refusal('rate_limited', { retryAfter: data.retryAfter!, limit: data.name! }, words)
  const { code, ...fields } = data
  return typeof code === 'string' && Object.hasOwn(BACKEND_ERRORS, code) ? refusal(code as BackendErrorCode, fields, words) : refusedByApp(data)
}

/** How Convex says that a function is not deployed: the app has no such file. */
const NO_FUNCTION = /could not find (?:public |internal )?(?:function|module)/i

/** Whether a call failed because the app has no file by that name. */
export const isMissingFunction = (error: unknown): boolean => error instanceof Error && NO_FUNCTION.test(error.message)
