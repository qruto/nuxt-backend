// The package's preset for the error-reporting SDK (@sentry/nuxt), shared by
// its client and server config: what the SDK collects, the scrubbing every
// event, span, breadcrumb, log line and feedback report goes through before
// it leaves, and the sampling. The backend's own reports are scrubbed the same way
// (src/convex/core/monitoring/envelope.ts). An app's own `sentry.client.config.ts` or
// `sentry.server.config.ts` replaces the package's whole, this preset with it.
import { isVisitorHeader, scrubEvent, scrubFields, scrubText } from '../../../convex/core/monitoring/envelope.js'

/**
 * What the SDK collects: no user it fills in itself, no cookies, no request
 * or response bodies, no model inputs or outputs, no local variables, and
 * of the headers only the ones listed: a host adds the visitor's address and
 * city to a request, under names of its own. The package sets no user on a
 * report; the user feedback widget asks for no name or address.
 */
export const DATA_COLLECTION = {
  userInfo: false,
  cookies: false,
  httpHeaders: { allow: ['accept', 'content-type', 'content-length', 'user-agent'] },
  httpBodies: [] as never[],
  genAI: { inputs: false, outputs: false },
  stackFrameVariables: false,
}

/**
 * A log line with its message scrubbed, and its attributes as an event's
 * fields are: a console call's object arguments arrive there whole
 * (`{ email, code }`), walked, with every secret-named field replaced.
 */
function scrubLog<Log extends { message: unknown, attributes?: Record<string, unknown> }>(log: Log): Log {
  if (typeof log.message === 'string') log.message = scrubText(log.message)
  if (log.attributes) log.attributes = scrubFields(log.attributes)
  return log
}

/** What the attribute of a request's header starts with. */
const REQUEST_HEADER = 'http.request.header.'

/** A span attribute's value with its text scrubbed: a string, a list's strings, or an attribute object's `value`. */
function scrubAttribute(value: unknown): unknown {
  if (typeof value === 'string') return scrubText(value)
  if (Array.isArray(value)) return value.map(scrubAttribute)
  if (value !== null && typeof value === 'object' && 'value' in value) return { ...value, value: scrubAttribute(value.value) }
  return value
}

/** The attributes the SDK names after the app's own query and route parameters: `query.token`, `params.token`. */
const OWN_PARAM = /^(query|params|url\.path\.parameter)\.(.+)$/

/** An attribute scrubbed: by its parameter's name as well when it holds one, and a route's as the part of a path it is. */
function scrubNamedAttribute(key: string, value: unknown): unknown {
  const [, kind, name] = OWN_PARAM.exec(key) ?? []
  if (!name) return scrubAttribute(value)
  const named = scrubFields({ [name]: value })[name]
  return kind !== 'query' && typeof named === 'string' ? scrubText(`/${named}`).slice(1) : scrubAttribute(named)
}

/**
 * A span as the SDK streams it, its name and its attributes' text scrubbed:
 * a page load's, a navigation's or a request's URL and query (`url.full`,
 * `http.query`). The attributes' names are the SDK's own conventions
 * (`session.id`), and stay, but for a parameter of the app's
 * (`query.token`), whose name says what it holds. A request header that says where the visitor is goes.
 */
function scrubSpan<Span extends { name: string, attributes?: Record<string, unknown> }>(span: Span): Span {
  span.name = scrubText(span.name)
  if (span.attributes) span.attributes = Object.fromEntries(Object.entries(span.attributes)
    .filter(([key]) => !key.startsWith(REQUEST_HEADER) || !isVisitorHeader(key.slice(REQUEST_HEADER.length)))
    .map(([key, value]) => [key, scrubNamedAttribute(key, value)]))
  return span
}

/** A breadcrumb scrubbed like an event's. */
function scrubBreadcrumb<Crumb extends Record<string, unknown>>(crumb: Crumb): Crumb {
  return scrubEvent({ breadcrumbs: [crumb] }).breadcrumbs![0] as Crumb
}

/**
 * The callbacks every event, span, breadcrumb and log line goes through
 * last: addresses, credentials and secret-named parameters and fields
 * replaced, a request's cookies and body and its visitor's address dropped, a user
 * kept by its id alone. Spans stream one by one (the SDK's default
 * `traceLifecycle`), so `beforeSendSpan` scrubs them: no transaction is
 * built. A feedback report and a replay skip `beforeSend`;
 * {@link scrubbingIntegration} scrubs them.
 */
export const SCRUBBING = {
  beforeSend: <Event extends object>(event: Event): Event => scrubEvent(event as never) as Event,
  beforeSendSpan: <Span extends { name: string, attributes?: Record<string, unknown> }>(span: Span): Span => scrubSpan(span),
  beforeBreadcrumb: <Crumb extends object>(crumb: Crumb): Crumb => scrubBreadcrumb(crumb as Record<string, unknown>) as Crumb,
  beforeSendLog: <Log extends { message: unknown, attributes?: Record<string, unknown> }>(log: Log): Log => scrubLog(log),
}

/** What the integration needs of the SDK's client: its last hook on an event, after every event processor. */
interface ScrubbedClient {
  on: (hook: 'postprocessEvent', callback: (event: { type?: string, urls?: unknown }) => void) => unknown
}

/**
 * The integration that scrubs a feedback report and the event a replay
 * travels with, which no `before…` callback sees: its page's URL, its
 * request and its breadcrumbs, and the pages a replay visited, the moment
 * every event processor is done with it.
 */
export function scrubbingIntegration(): { name: string, setup: (client: ScrubbedClient) => void } {
  return {
    name: 'NuxtBackendScrubbing',
    setup(client) {
      client.on('postprocessEvent', (event) => {
        if (event.type !== 'feedback' && event.type !== 'replay_event') return
        scrubEvent(event as never)
        if (Array.isArray(event.urls)) event.urls = event.urls.map(url => scrubText(String(url)))
      })
    },
  }
}

/** The console levels sent as log lines, from the browser and the Nuxt server. */
export const LOG_LEVELS = ['warn', 'error'] as const

/**
 * Session replay, once a visitor allowed it: nothing sent until an error
 * (`replaysOnErrorSampleRate`), then the minute before it and the rest of
 * that visit, until 15 idle minutes or an hour end its session; every text,
 * input and medium masked. What it records is scrubbed in `./replay.ts`.
 */
export const REPLAY = {
  sampling: { replaysSessionSampleRate: 0, replaysOnErrorSampleRate: 1 },
  privacy: { maskAllText: true, maskAllInputs: true, blockAllMedia: true },
} as const

/** Traces: every request in dev, one in ten in production. */
export const tracesSampleRate = (dev: boolean): number => dev ? 1 : 0.1
