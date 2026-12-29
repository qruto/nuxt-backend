// Session replay's integration, in a chunk of its own: ./observe.client.ts
// imports this file only once a visitor allows replay, so its recorder never
// reaches a page that does not record. The recorder masks what a page says;
// this file scrubs the addresses it keeps, as every other report's are: the
// page's own, and those its links, forms and frames point to.
import { replayIntegration } from '@sentry/nuxt'
import { scrubFields, scrubText } from '../../../convex/core/monitoring/envelope.js'

/** The attributes that hold an address, `rr_src` a frame's as the recorder names it. */
const ADDRESSES = ['href', 'xlink:href', 'src', 'rr_src', 'srcset', 'data', 'action', 'formaction', 'cite']

/** An element as the recorder keeps it, or a change to its attributes. */
interface RecordedNode {
  attributes?: Record<string, unknown>
  childNodes?: RecordedNode[]
}

/** What the recorder keeps of a page: its address (`href`), a picture of it (`node`), or what changed in it. */
interface RecordedPage {
  data?: { href?: string, node?: RecordedNode, adds?: Array<{ node: RecordedNode }>, attributes?: RecordedNode[] }
}

/** Scrub the addresses of an element and of everything in it, in place. */
function scrubNode(node: RecordedNode): void {
  for (const name of ADDRESSES) {
    const value = node.attributes?.[name]
    if (typeof value === 'string') node.attributes![name] = scrubText(value)
  }
  node.childNodes?.forEach(scrubNode)
}

/** Scrub the addresses in what the recorder kept of a page. */
function scrubPage<Recorded extends RecordedPage>(event: Recorded): Recorded {
  const { data } = event
  if (typeof data?.href === 'string') data.href = scrubText(data.href)
  if (data?.node) scrubNode(data.node)
  data?.adds?.forEach(({ node }) => scrubNode(node))
  // A change of the page lists the attributes that changed, by element.
  if (Array.isArray(data?.attributes)) data.attributes.forEach(scrubNode)
  return event
}

/**
 * The replay integration, scrubbing what it records: a navigation, a request
 * or a breadcrumb through the SDK's own option, the page through a plugin of
 * its recorder, whose options the SDK passes on as they are. An SDK that
 * keeps them elsewhere gets no replay (`null`), rather than one unscrubbed.
 */
export function createReplay(options: NonNullable<Parameters<typeof replayIntegration>[0]>): ReturnType<typeof replayIntegration> | null {
  const replay = replayIntegration({
    ...options,
    // The `options` entry is the recorder's own settings.
    beforeAddRecordingEvent: event => event.data.tag === 'options' ? event : { ...event, data: scrubFields(event.data as never) } as typeof event,
  })
  const { _recordingOptions: recorder } = replay as unknown as { _recordingOptions?: { plugins?: unknown[] } }
  if (!recorder) {
    if (import.meta.dev) console.error('[nuxt-backend] session replay is off: this version of @sentry/nuxt gives no way to scrub what it records.')
    return null
  }
  recorder.plugins = [{ name: 'nuxt-backend/scrub', options: {}, eventProcessor: scrubPage }]
  return replay
}
