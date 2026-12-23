import { paginationResultValidator } from 'convex/server'
import { v } from 'convex/values'
import { vAiFlag, vJobProgress, vJobStatus } from '../components/backend/schema.js'

// The shapes AI's console functions answer, shared by the component that
// reads the rows and the functions that hand them on.

/** One person's costs over the window, as the Costs tab lists them. */
const vPersonCost = v.object({
  /** An account id, `guest` for visitors, or the billing entity a run was paid by without a member (`app` for the app's own). */
  who: v.string(),
  /** The account's name and address while it exists; absent for guests, workspaces and deleted accounts. */
  name: v.optional(v.string()),
  email: v.optional(v.string()),
  usd: v.number(),
  input: v.number(),
  output: v.number(),
  runs: v.number(),
})

/** What AI cost over a window (`getAdminCosts`): the admin console's Costs tab. */
export const vAiCosts = v.object({
  since: v.number(),
  usd: v.number(),
  runs: v.number(),
  /** Day by day, oldest first: what the whole app's AI cost. A day without any is absent. */
  days: v.array(v.object({ day: v.number(), usd: v.number(), runs: v.number() })),
  people: v.array(vPersonCost),
  /** `true` when the window held more person rows than one read takes: the people cover its newest days. The totals are whole. */
  truncated: v.boolean(),
})

/** A flag as the Moderation tab lists it. */
export const vModerationFlag = v.object({ id: v.string(), at: v.number(), ...vAiFlag })

/** A page of the Moderation tab, newest first. */
export const vModerationPage = v.object({ page: v.array(vModerationFlag), isDone: v.boolean(), continueCursor: v.string() })

/** A decision's statement of reasons (DSA Art. 17). */
export const vModerationStatement = v.object({
  id: v.string(),
  at: v.number(),
  decision: v.union(v.literal('blocked'), v.literal('flagged')),
  automated: v.boolean(),
  categories: v.array(v.string()),
  providers: v.array(v.string()),
  policyVersion: v.optional(v.string()),
  subject: v.optional(v.string()),
  stage: v.optional(v.string()),
})

// The shapes the app's own AI functions answer: the chat, the knowledge
// store, the stream and the job queue a `backend/*.ts` file exports.

/** A page of a paginated read, as Convex's `paginate` answers it. */
const page = paginationResultValidator

/** One thread in a person's list (`ChatThread`). */
export const vChatThread = v.object({ id: v.string(), title: v.string(), updatedAt: v.number() })

/** One message of a thread (`ChatMessage`). */
export const vChatMessage = v.object({
  id: v.string(),
  role: v.union(v.literal('user'), v.literal('assistant')),
  text: v.string(),
  status: v.union(v.literal('streaming'), v.literal('done'), v.literal('failed')),
})

/** What a page already holds of the replies being written (`ChatStreamArgs`). */
export const vChatStreamArgs = v.object({ cursors: v.array(v.object({ streamId: v.string(), cursor: v.number() })) })

/** A page of a thread's messages, newest first, or what the replies being written gained. */
export const vChatMessagePage = v.object({
  ...page(vChatMessage).fields,
  streams: v.optional(v.array(v.object({ streamId: v.string(), messageId: v.string(), start: v.number(), end: v.number(), text: v.string() }))),
})

/** A document of a knowledge store, as its page lists it (`KnowledgeDocument`). */
export const vKnowledgeDocument = v.object({
  id: v.string(),
  title: v.string(),
  status: v.union(v.literal('pending'), v.literal('ready'), v.literal('failed')),
  addedBy: v.string(),
  createdAt: v.number(),
})

/** A page of a store's documents. */
export const vKnowledgeDocumentPage = page(vKnowledgeDocument)

/** What a search found (`KnowledgePassage[]`). */
export const vKnowledgeSearch = v.object({
  passages: v.array(v.object({ text: v.string(), score: v.number(), document: v.object({ id: v.string(), title: v.string() }) })),
})

/** A stream's text so far, and where it stands. */
export const vStreamBody = v.object({
  text: v.string(),
  status: v.union(v.literal('pending'), v.literal('streaming'), v.literal('done'), v.literal('error'), v.literal('timeout')),
})

/** A catalog error's payload: `{ code, ...fields }`. */
const vErrorPayload = v.record(v.string(), v.any())

/** A job as `getJob` reads it (`Job`). */
export const vJobView = v.object({
  id: v.string(),
  kind: v.string(),
  status: vJobStatus,
  waitingOn: v.optional(v.union(v.literal('line'), v.literal('owner'), v.literal('paused'))),
  position: v.optional(v.union(v.number(), v.null())),
  estimatedWait: v.optional(v.number()),
  progress: v.optional(vJobProgress),
  result: v.optional(v.any()),
  error: v.optional(vErrorPayload),
  joinedAt: v.number(),
  startedAt: v.optional(v.number()),
  endedAt: v.optional(v.number()),
  canCancel: v.boolean(),
  provenance: v.optional(v.object({ models: v.array(v.string()), finishedAt: v.number(), inputs: v.array(v.string()) })),
  charged: v.number(),
  free: v.boolean(),
})

/** A job as the admin console lists it (`AdminJob`). */
export const vAdminJobView = v.object({
  id: v.string(),
  kind: v.string(),
  owner: v.string(),
  userId: v.optional(v.string()),
  tier: v.optional(v.string()),
  status: vJobStatus,
  guest: v.boolean(),
  attempts: v.number(),
  retries: v.number(),
  cost: v.number(),
  price: v.optional(v.number()),
  joinedAt: v.number(),
  startedAt: v.optional(v.number()),
  endedAt: v.optional(v.number()),
  error: v.optional(vErrorPayload),
  lastError: v.optional(v.string()),
  deadLetter: v.boolean(),
})

/** A page of the Queue tab's jobs, newest first. */
export const vAdminJobPage = page(vAdminJobView)

const vRunningWaiting = { running: v.number(), waiting: v.number() }

/** The queue at a glance (`getQueue`): its tiers and its models. */
export const vQueueOverview = v.object({
  paused: v.boolean(),
  pausedAi: v.boolean(),
  concurrency: v.number(),
  configuredConcurrency: v.number(),
  shared: v.number(),
  averageMs: v.union(v.number(), v.null()),
  ...vRunningWaiting,
  guests: v.union(v.object(vRunningWaiting), v.null()),
  trimmed: v.boolean(),
  tiers: v.array(v.object({
    name: v.string(),
    feature: v.union(v.string(), v.null()),
    headStart: v.number(),
    perOwner: v.number(),
    dedicated: v.number(),
    dedicatedInEffect: v.number(),
    budget: v.union(v.object({ units: v.number(), period: v.number() }), v.null()),
    overridden: v.array(v.string()),
    ...vRunningWaiting,
  })),
  models: v.array(v.object({ model: v.string(), perMinute: v.number(), min: v.number(), max: v.number(), count429: v.number(), last429At: v.union(v.number(), v.null()) })),
})
