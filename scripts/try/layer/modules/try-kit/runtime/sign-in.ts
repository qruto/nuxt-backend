import { createError, defineEventHandler, getRequestHeader, type H3Event, readBody } from 'h3'
import { fromOwnPage, notesRefusal } from './notes'

// One click signs in as one of the sample's people (SignInAs.vue): the page
// asks for a code as any visitor does, then asks the dev server for it. A
// local deployment echoes each code to its log, where the maintainer would
// read it, and that log is where this finds it: no session is made up, and
// no check is skipped.

/** The local deployment's log, and the key that reads it (scripts/try/kit.mjs gives both). */
export interface DeploymentLog {
  url: string
  adminKey: string
}

/** A page of the log, as the deployment answers it: what `convex logs` prints. An entry's time is in seconds. */
interface LogPage {
  newCursor: number
  entries: { timestamp: number, logLines?: string[] }[]
}

/** How long a code is waited for: it is in the log by the time the page asks. */
const WAIT_MS = 10_000

/** The newest code a page of the log echoes for an address, sent at `since` or later. */
export function codeIn(page: LogPage, email: string, since: number): string | null {
  const lines = page.entries.filter(entry => entry.timestamp * 1000 >= since).flatMap(entry => entry.logLines ?? [])
  const echo = `(sign-in) for ${email}: `
  const line = lines.findLast(each => each.includes(echo))
  return line?.split(echo)[1]!.slice(0, 6) ?? null
}

/** The code sent to an address at `since` or later, read from the log; `null` when none shows up in time. */
async function waitForCode({ url, adminKey }: DeploymentLog, email: string, since: number): Promise<string | null> {
  const signal = AbortSignal.timeout(WAIT_MS)
  let cursor = 0
  while (!signal.aborted) {
    try {
      // fallow-ignore-next-line security-sinks -- the kit's own local deployment on a loopback port, never a request's input; verified 2026-12-28
      const response = await fetch(`${url}/api/stream_function_logs?cursor=${cursor}`, { headers: { authorization: `Convex ${adminKey}` }, signal })
      if (!response.ok) return null
      const page = await response.json() as LogPage
      const code = codeIn(page, email, since)
      if (code) return code
      cursor = page.newCursor
    }
    catch { return null }
  }
  return null
}

/**
 * Whether a request came from this machine: the connection, and each address
 * a proxy says it passed on. Portless listens for the whole network and adds
 * the caller's address, so another machine that names this host is seen here.
 */
function fromThisMachine(event: H3Event): boolean {
  const passedOn = getRequestHeader(event, 'x-forwarded-for')?.split(',').map(address => address.trim()) ?? []
  return [...passedOn, event.node.req.socket?.remoteAddress]
    .every(address => !address || address === '::1' || /^(?:::ffff:)?127\./.test(address))
}

/**
 * The endpoint: refused (404) outside a dev server, refused (403) to another
 * machine and to a page of another site, refused (422) for an address that is none of theirs, and
 * otherwise the code just sent to that address.
 */
export function createCodeHandler({ emails, log, dev }: { emails: readonly string[], log: () => DeploymentLog, dev: boolean }) {
  return defineEventHandler(async (event) => {
    if (notesRefusal({ dev, nodeEnv: process.env.NODE_ENV })) throw createError({ statusCode: 404, statusMessage: 'Not Found' })
    if (event.method !== 'POST') throw createError({ statusCode: 405, statusMessage: 'Method Not Allowed' })
    if (!fromThisMachine(event)) throw createError({ statusCode: 403, statusMessage: 'Codes stay on this machine.' })
    const host = getRequestHeader(event, 'x-forwarded-host') ?? getRequestHeader(event, 'host')
    if (!fromOwnPage(getRequestHeader(event, 'origin'), host)) throw createError({ statusCode: 403, statusMessage: 'Codes go to this site\'s own pages.' })
    const body = await readBody(event).catch(() => null) as { email?: unknown, since?: unknown } | null
    const email = emails.find(each => each === body?.email)
    if (!email) throw createError({ statusCode: 422, statusMessage: 'Not one of the sample\'s people.' })
    const code = await waitForCode(log(), email, Number(body?.since) || 0)
    if (!code) throw createError({ statusCode: 504, statusMessage: 'No code showed up in the deployment\'s log.' })
    return { code }
  })
}
