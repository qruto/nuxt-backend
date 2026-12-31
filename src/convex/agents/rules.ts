// How long everything about a connected AI assistant lasts, and how many
// one person may connect. Runtime-neutral, so the component that keeps the
// rows, the routes that hand tokens out and the docs read one table.

const SECOND = 1000
const MINUTE = 60 * SECOND
const DAY = 24 * 60 * MINUTE

/** How long the consent page waits for an answer. */
export const AGENT_REQUEST_TTL_MS = 10 * MINUTE

/** How long the code of an allowed request can be exchanged. */
export const AGENT_CODE_TTL_MS = 5 * MINUTE

/** How long a used code is remembered, so a second use of it is noticed. */
export const AGENT_CODE_MEMORY_MS = 10 * MINUTE

/** How long an access token works. Its connection is read on every call, so ending that ends it at once. */
export const AGENT_ACCESS_TTL_MS = 60 * MINUTE

/** A connection nobody used for this long ends. */
export const AGENT_IDLE_TTL_MS = 30 * DAY

/** A connection ends this long after it was allowed, however busy: the person is asked again. */
export const AGENT_CONNECTION_TTL_MS = 365 * DAY

/**
 * How long an exchanged refresh token may be exchanged again: an app that
 * runs twice on one machine renews twice in the same moment.
 */
export const AGENT_ROTATION_GRACE_MS = 60 * SECOND

/** The most apps one person has connected at a time. */
export const AGENT_CONNECTIONS_MAX = 50

/** How often one connection may renew its tokens in an hour. An app renews once, when its access token ends. */
export const AGENT_RENEWALS_PER_HOUR = 30

/** `lastUsedAt` is written at most this often, so a busy app does not write a row on every call. */
export const AGENT_LAST_USED_GRANULARITY_MS = 60 * MINUTE
