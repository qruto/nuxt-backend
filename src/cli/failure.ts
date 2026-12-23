import { ConvexCliError } from '../convex-cli'

// Why a command did not do what it was asked, and the one place that turns
// it into an exit code. A command names the kind of each failure, returns it
// or throws it, and never sets `process.exitCode` itself.

/**
 * What stands behind a failure: `refused` (the command would not run as
 * asked), `failed` (a check or a step of it failed), `unanswered` (a provider
 * or the deployment did not answer: run it again), `person` (a sign-in, a
 * key, a step in a dashboard).
 */
export type FailureKind = 'refused' | 'failed' | 'unanswered' | 'person'

/** One failure, as a command reports it: {@link EnvelopeError} (./contract) with its kind, `fix` and `docs` filled in when left out. */
export interface Failure {
  /** Stable: a finding's id when a check raised it. */
  code: string
  message: string
  /** One command that fixes it. */
  fix?: string | null
  /** The page that explains it; the command's section of the CLI page when left out. */
  docs?: string
  /** `failed` when left out. */
  kind?: FailureKind
}

/** What each exit code means, on every command. */
export const EXIT_CODES = {
  0: 'done; warnings are allowed',
  1: 'a check or a run failed',
  2: 'usage, or a refusal: an unknown flag, a missing input, `--prod` without `--yes`, a deploy key for another deployment',
  3: 'it needs a person: a sign-in, or a step in a provider\'s dashboard',
  4: 'a provider or the deployment did not answer: run it again',
  130: 'interrupted',
} as const

/** The kinds from the one that decides the exit code first to the one that decides it last. */
const CODE_OF_KIND: ReadonlyArray<[FailureKind, keyof typeof EXIT_CODES]> = [['refused', 2], ['failed', 1], ['unanswered', 4], ['person', 3]]

/** The exit code of a run that ended with these failures. */
export function exitCodeOf(failures: readonly Failure[]): keyof typeof EXIT_CODES {
  return CODE_OF_KIND.find(([kind]) => failures.some(failure => (failure.kind ?? 'failed') === kind))?.[1] ?? 0
}

/** Thrown to stop a command with a failure of its own, at any depth. */
export class CommandFailure extends Error {
  override name = 'CommandFailure'
  readonly failure: Failure
  constructor(failure: Failure) {
    super(failure.message)
    this.failure = failure
  }
}

/** Stop the command before it does anything: a wrong input, or a run it will not make. */
export function refusal(message: string, details: Partial<Pick<Failure, 'code' | 'fix' | 'docs'>> = {}): CommandFailure {
  return new CommandFailure({ code: 'refused', ...details, message, kind: 'refused' })
}

/** Ctrl-C at a question. */
export class Interrupted extends Error {
  override name = 'Interrupted'
}

/** A sign-in the Convex CLI asks for: no login, one that expired, or an account without access. */
const SIGN_IN = /not logged in|npx convex login|MissingAccessToken|Not Authorized|\b401 Unauthorized/i

/** A deployment nobody has set up yet. */
const NO_DEPLOYMENT = /No CONVEX_DEPLOYMENT set|no deployment|configure a Convex project/i

/** Nothing at the other end: the network, a server error, or a local backend that is not running. */
const UNANSWERED = /fetch failed|\bE(?:CONN\w+|NOTFOUND|AI_AGAIN|TIMEDOUT|PIPE|HOSTUNREACH|NETUNREACH)\b|timed out|timeout|isn't running|unable to (?:connect|reach)|\b(?:429 Too Many|50[0234] (?:Internal|Bad|Service|Gateway))/i

/** A request that never got an answer worth reading: aborted, refused by the network, limited, or a server error. */
function wentUnanswered(error: Error): boolean {
  const { statusCode, cause } = error as { statusCode?: unknown, cause?: unknown }
  // A status says it all (0 is no answer at all): the body quoted beside it may hold any words.
  if (typeof statusCode === 'number') return [0, 408, 429].includes(statusCode) || statusCode >= 500
  if (['AbortError', 'TimeoutError'].includes(error.name)) return true
  return UNANSWERED.test(`${error.message} ${cause instanceof Error ? `${cause.message} ${(cause as { code?: string }).code ?? ''}` : ''}`)
}

/** What a failed run of the Convex CLI means. */
function convexFailure(error: ConvexCliError): Omit<Failure, 'message'> {
  if (error.timedOut) return { code: 'deployment-unanswered', kind: 'unanswered' }
  if (NO_DEPLOYMENT.test(error.stderrTail)) return { code: 'no-deployment', kind: 'refused', fix: 'npx nuxt-backend dev' }
  if (SIGN_IN.test(error.stderrTail)) return { code: 'convex-login', kind: 'person', fix: 'npx convex login' }
  return UNANSWERED.test(error.stderrTail) ? { code: 'deployment-unanswered', kind: 'unanswered' } : { code: 'deployment-refused' }
}

/** Any error as the failure it stands for. `message`, when given, says what the command was doing, in place of the error's own. */
export function failureOf(error: unknown, message?: string): Failure {
  if (error instanceof CommandFailure) return error.failure
  const own = error instanceof Error ? error.message : String(error)
  const said = message ?? own.replace(/^\[nuxt-backend\] /, '')
  if (error instanceof ConvexCliError) return { ...convexFailure(error), message: said }
  if (error instanceof Error && wentUnanswered(error)) return { code: 'unanswered', message: said, kind: 'unanswered' }
  return { code: 'failed', message: said }
}
