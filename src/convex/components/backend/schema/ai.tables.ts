import { defineTable } from 'convex/server'
import { v } from 'convex/values'

/** Where a stream is, as `ai.stream`'s `body` answers it. */
export const vAiStreamStatus = v.union(v.literal('pending'), v.literal('streaming'), v.literal('done'), v.literal('error'), v.literal('timeout'))

/** A metered stream's request, as the `aiRequests` table stores it. */
export const vAiRequest = v.object({
  /** Its row in `aiStreams`. */
  streamId: v.string(),
  /** Which `ai.stream({ name })` definition drives this request. */
  name: v.string(),
  /** The billing entity (workspace/user) the credits reserve against. */
  entityId: v.string(),
  /** The signed-in caller (for member attribution inside workspaces). */
  userId: v.string(),
  /** JSON-encoded handler args; empty once the stream is over. */
  args: v.string(),
  meterId: v.optional(v.string()),
  cost: v.number(),
  externalId: v.string(),
  status: v.union(v.literal('reserved'), v.literal('streaming'), v.literal('settled'), v.literal('released')),
  createdAt: v.number(),
  /** What ends the request if nobody does: until it is opened, the wait `streamTimeout` sets; from then on, the longest its run can take. */
  timer: v.optional(v.id('_scheduled_functions')),
  /** When its text goes, once it is over: the app's `ai.streamRetention` after it started. A row of 0.8 has none, and goes first. */
  deleteAt: v.optional(v.number()),
})

/** A knowledge document, as the `aiDocuments` table stores it. */
export const vAiDocument = v.object({
  /** The knowledge store: its embedding model and dimension. */
  store: v.string(),
  /** The namespace: the billing entity whose members find it, or `app`. */
  owner: v.string(),
  /** The member who added it; empty for the app's own. */
  addedBy: v.string(),
  title: v.string(),
  key: v.optional(v.string()),
  status: v.union(v.literal('pending'), v.literal('ready'), v.literal('failed')),
  entryId: v.optional(v.string()),
  characters: v.number(),
  createdAt: v.number(),
  remove: v.string(),
  read: v.string(),
  namespaces: v.optional(v.string()),
  removeNamespace: v.optional(v.string()),
})

/** A flag of the safety classifier, as `aiFlags` keeps it beside when it expires. */
export const vAiFlag = {
  userId: v.optional(v.string()),
  owner: v.optional(v.string()),
  subject: v.optional(v.string()),
  stage: v.optional(v.string()),
  categories: v.array(v.string()),
  /** Refused under the app's `moderation.block`, or only recorded. */
  blocked: v.boolean(),
  /** One of the app's `moderation.escalate` categories: for an administrator to look at. */
  escalate: v.boolean(),
  /** The classifier that flagged it. */
  model: v.string(),
  /** The providers' own codes for what they found, beside the shared `categories`. */
  codes: v.optional(v.array(v.string())),
  /** Every provider the check asked, in order: the text classifier, the image providers, a second opinion, a known-abuse match. */
  providers: v.optional(v.array(v.string())),
  /** The combined score per shared category, and whether any provider could judge it. */
  scores: v.optional(v.record(v.string(), v.object({ score: v.number(), supported: v.boolean() }))),
  /** The thresholds the check ran on. */
  thresholds: v.optional(v.record(v.string(), v.number())),
  /** The app's moderation policy version (`moderation.policy.version`), named in its statement of reasons. */
  policyVersion: v.optional(v.string()),
  /** Decided by automated means: every check is, until an administrator reviews it. */
  automated: v.optional(v.boolean()),
  /** A known-abuse match's evidence: the image's SHA-256, never the image. */
  hash: v.optional(v.string()),
  /** The playbook a match follows: `csam` for known child sexual abuse material. */
  playbook: v.optional(v.literal('csam')),
  /** The policy it was judged under, as `defineBackend({ ai: { moderation } })` set it then. */
  policy: v.optional(v.string()),
  /** Kept through an erasure until it expires, under the pseudonym: escalated, or child sexual exploitation refused. */
  legalHold: v.optional(v.boolean()),
}

/**
 * Metered-stream request plumbing for `backend.ai.stream` — the HTTP stream
 * endpoint can't carry Convex args, so `start` records the request (args,
 * billing entity, reservation) and the HTTP dispatcher loads it by stream id.
 * Status mirrors the credit reservation: `reserved` → `streaming` (the
 * one dispatch that claimed it runs the model) → `settled` (event
 * ingested) or `released` (failed — nothing charged). Rows are plumbing, not
 * a usage ledger — the provider event is the durable record; they are safe to
 * prune, and take their stream with them.
 */
export const aiTables = {
  aiRequests: defineTable(vAiRequest)
    .index('streamId', ['streamId'])
    // Maintenance: finished requests past their window, and open ones nobody finished.
    .index('status_deleteAt', ['status', 'deleteAt'])
    .index('status_createdAt', ['status', 'createdAt'])
    // An account's erasure, and a workspace's.
    .index('userId', ['userId'])
    .index('entityId', ['entityId']),
  /**
   * Where each stream is. Its id is the one `start` hands out, and the key
   * to the text: a row of its own, so a page that follows the text reads
   * nothing of the request, whose arguments may be large.
   */
  aiStreams: defineTable({ status: vAiStreamStatus }),
  /**
   * A stream's text, in the pieces its writer saved: `order` counts them
   * from 0. A stream has at most `TEXT_PIECES` of them (`ai.ts`).
   */
  aiStreamText: defineTable({ streamId: v.id('aiStreams'), order: v.number(), text: v.string() })
    .index('streamId_order', ['streamId', 'order']),
  /**
   * Who owns each chat thread (`ai.chat`): the thread lives in the app's
   * Agent component, this row says which chat, billing entity (or `app`)
   * and person it belongs to, its title and when it last changed. The two
   * handles reach back into the Agent component: `remove` deletes the
   * thread with its messages (an erasure calls it), `read` lists its
   * messages (an export reads through it).
   */
  aiThreads: defineTable({
    threadId: v.string(),
    chat: v.string(),
    /** The billing entity that pays for its replies, or `app` for a chat the app pays for. */
    owner: v.string(),
    userId: v.string(),
    title: v.string(),
    updatedAt: v.number(),
    remove: v.string(),
    read: v.string(),
  })
    .index('threadId', ['threadId'])
    .index('userId_chat_owner_updatedAt', ['userId', 'chat', 'owner', 'updatedAt'])
    // A workspace's erasure.
    .index('owner', ['owner'])
    // An account's erasure and export.
    .index('userId', ['userId']),
  /**
   * The documents of a knowledge store (`ai.knowledge`): the passages and
   * their embeddings live in the app's RAG component, this row holds the
   * document's owner, who added it, its title and status. `remove`
   * deletes its entry there; `read` lists its passages for an export;
   * `namespaces` and `removeNamespace` find its owner's namespace there
   * and delete it, passages and all, when the owner goes.
   */
  aiDocuments: defineTable(vAiDocument)
    .index('store_owner_createdAt', ['store', 'owner', 'createdAt'])
    .index('store_owner_key', ['store', 'owner', 'key'])
    .index('owner', ['owner'])
    .index('addedBy', ['addedBy']),
  /**
   * What made each generated file `ctx.storeImage` (`defineBackend({ ai: {
   * provenance } })`) or `ctx.storeMedia` stored: the models, when, and the ids of the app's own rows
   * and files it was made from — never their content. The file itself
   * lives in the app's storage, its content credentials written in.
   */
  aiProvenance: defineTable({
    storageId: v.string(),
    /** The job whose step stored it, when a step did. */
    jobId: v.optional(v.string()),
    /** The billing entity it was made for (a job's owner), or `app`. */
    owner: v.string(),
    models: v.array(v.string()),
    inputs: v.array(v.string()),
    sourceType: v.union(v.literal('trainedAlgorithmicMedia'), v.literal('compositeWithTrainedAlgorithmicMedia')),
    /** The label of the signed manifest written into the file; unset when none was. */
    manifest: v.optional(v.string()),
    createdAt: v.number(),
  })
    .index('storageId', ['storageId'])
    .index('jobId', ['jobId'])
    // A workspace's erasure.
    .index('owner', ['owner']),
  /**
   * What the safety classifier flagged (`defineBackend({ ai: { moderation } })`):
   * categories only, never the content, until `expiresAt` (the app's
   * `moderation.log.ttl`). `userId` is who the content came from, `owner`
   * the billing entity, `subject` and `stage` the app's id of what was
   * checked and where. The admin console's Moderation tab lists them.
   */
  aiFlags: defineTable({ ...vAiFlag, expiresAt: v.number() })
    .index('by_expiresAt', ['expiresAt'])
    .index('by_userId', ['userId'])
    .index('by_owner', ['owner'])
    .index('by_escalate', ['escalate']),
  /**
   * What AI cost, per person per UTC day: the job queue's steps, metered
   * actions, streams, chat replies and knowledge embeddings, each added as
   * its model calls end (a failed run's calls included, since they were
   * paid for), and the runs that ended that day. The admin console's Costs
   * tab lists the costliest people from it. `who` is the member who made
   * the calls, `guest:0` to `guest:7` for visitors' jobs, else the billing
   * entity that paid.
   */
  aiCosts: defineTable({
    /** The UTC day, as its first millisecond. */
    day: v.number(),
    who: v.string(),
    /** The billing entity the latest of these runs was paid by, or `app`. */
    owner: v.string(),
    /** US dollars, as the gateway reported them; calls through a key of your own report none. */
    usd: v.number(),
    input: v.number(),
    output: v.number(),
    cached: v.number(),
    /** Runs that ended that day: a job (done, failed or canceled), or one metered call, stream, reply or embedding. */
    runs: v.number(),
  })
    .index('by_day_and_who', ['day', 'who'])
    .index('by_who', ['who']),
  /**
   * The same costs summed for the whole app per UTC day, in a few rows a day
   * (`shard`, picked by who spent), so calls made at once rarely write the
   * same one. Written in the same mutation as the person's row: the Costs
   * tab's totals and the AI spend alert read these, never the people's rows.
   */
  aiCostDays: defineTable({
    day: v.number(),
    shard: v.number(),
    usd: v.number(),
    input: v.number(),
    output: v.number(),
    cached: v.number(),
    runs: v.number(),
  })
    .index('by_day_and_shard', ['day', 'shard']),
}

/** What a report decision did to the content. */
export const vDecisionAction = v.union(v.literal('hidden'), v.literal('dismissed'))

/** What a report decision rests on: the law, or the app's terms. */
export const vDecisionGround = v.union(v.literal('illegal'), v.literal('terms'))

/** Why someone reported content: the one-click reasons, and the notice form's legal ones. */
export const vReportReason = v.union(
  v.literal('abuse'),
  v.literal('sexual'),
  v.literal('violence'),
  v.literal('spam'),
  v.literal('intimate'),
  v.literal('child_abuse'),
  v.literal('copyright'),
  v.literal('illegal'),
  v.literal('other'),
)

/**
 * Content duties (`defineBackend({ admin: { reports } })`, `reports.ts`).
 * `reportSubjects` holds one row per reported thing of the app's (a table
 * and a row id), with how many reports are open on it, when its first open
 * intimate-image request came (the 48-hour clock) and the Art. 18 flag.
 * `reports` holds each one-click report and each notice of the public form:
 * a notifier's name and address stay here, for the outcome email, and never
 * reach the activity trail or the author. `reportDecisions` keeps every
 * decision with the SHA-256 of its appeal link's token, `reportAppeals`
 * the appeals, and `blockedFiles` the hashes of removed intimate images,
 * which a later upload of the same bytes is refused by. An erasure finds a
 * person by the indexes on the reporter, the notifier's address, the author
 * and the administrator who decided, flagged or answered (`eraseReports`).
 */
export const reportTables = {
  reportSubjects: defineTable({
    /** The app's table the content is in. */
    table: v.string(),
    /** Its row id. */
    subjectId: v.string(),
    /** `open` while a report waits; `hidden` or `dismissed` once decided. */
    status: v.union(v.literal('open'), v.literal('hidden'), v.literal('dismissed')),
    /** Open reports and notices on it. */
    open: v.number(),
    /** When its oldest open intimate-image request came: the 48-hour clock starts here. */
    intimateAt: v.optional(v.number()),
    /** Flagged as a suspected crime that threatens life or safety (DSA Art. 18): who flagged it, when, and a note. */
    crime: v.optional(v.object({ at: v.number(), by: v.string(), note: v.optional(v.string()) })),
    /** When a report hid it until someone decides (`holdFor`). */
    heldAt: v.optional(v.number()),
    /** Its latest decision. */
    decisionId: v.optional(v.id('reportDecisions')),
    updatedAt: v.number(),
  })
    .index('table_subjectId', ['table', 'subjectId'])
    .index('status_open', ['status', 'open'])
    .index('status_intimateAt', ['status', 'intimateAt'])
    .index('crimeBy', ['crime.by']),
  reports: defineTable({
    /** The content it is about; absent for a notice whose link the app could not place. */
    subject: v.optional(v.id('reportSubjects')),
    /** `report`: a signed-in person's one click; `notice`: the public form. */
    kind: v.union(v.literal('report'), v.literal('notice')),
    reason: vReportReason,
    details: v.optional(v.string()),
    /** The signed-in reporter: one open report per person and subject. */
    reporterId: v.optional(v.string()),
    /** The notice's link to the content, as the notifier gave it. */
    url: v.optional(v.string()),
    /**
     * The thing a notice sent from it names (`?table=&id=`), unchecked: a
     * notice on its own keeps it, and the Reports tab files it there once the
     * app's `describe` knows the thing.
     */
    hint: v.optional(v.object({ table: v.string(), id: v.string() })),
    /** Who sent the notice, for its receipt and outcome emails. */
    notifier: v.optional(v.object({ name: v.optional(v.string()), email: v.optional(v.string()), locale: v.optional(v.string()) })),
    /** The typed name that signs an intimate-image removal request. */
    signature: v.optional(v.string()),
    status: v.union(v.literal('open'), v.literal('closed')),
    outcome: v.optional(v.union(v.literal('hidden'), v.literal('dismissed'))),
    crime: v.optional(v.object({ at: v.number(), by: v.string(), note: v.optional(v.string()) })),
    createdAt: v.number(),
    closedAt: v.optional(v.number()),
  })
    .index('subject_status', ['subject', 'status'])
    .index('reporterId_subject_status', ['reporterId', 'subject', 'status'])
    .index('kind_status_subject', ['kind', 'status', 'subject'])
    .index('kind_status_subject_reason', ['kind', 'status', 'subject', 'reason'])
    .index('hint_status', ['hint.table', 'hint.id', 'status'])
    .index('hint_status_reason', ['hint.table', 'hint.id', 'status', 'reason'])
    .index('notifierEmail', ['notifier.email'])
    .index('crimeBy', ['crime.by'])
    .index('status_closedAt', ['status', 'closedAt']),
  reportDecisions: defineTable({
    subject: v.optional(v.id('reportSubjects')),
    /** The notice decided, for one the app could not place. */
    notice: v.optional(v.id('reports')),
    action: vDecisionAction,
    /** The facts and the term or law it rests on, as the administrator wrote them. */
    reason: v.string(),
    /** Whether the content broke the law or the app's terms. */
    ground: vDecisionGround,
    /** The administrator who decided. */
    by: v.string(),
    at: v.number(),
    /** Whose content it was, as `describe` said. */
    authorId: v.optional(v.string()),
    /** The SHA-256 of the appeal link's token; absent for a decision that restricted nothing. */
    appealTokenHash: v.optional(v.string()),
  })
    .index('subject', ['subject'])
    .index('subject_action', ['subject', 'action'])
    .index('appealTokenHash', ['appealTokenHash'])
    .index('by', ['by'])
    .index('authorId', ['authorId'])
    .index('at', ['at']),
  reportAppeals: defineTable({
    decision: v.id('reportDecisions'),
    /** What the author wrote; absent once the author was erased. */
    text: v.optional(v.string()),
    status: v.union(v.literal('open'), v.literal('upheld'), v.literal('reversed')),
    /** Reversed while the content was reported or hidden again, so it was not shown again: dismissing those reports shows it. */
    withheld: v.optional(v.boolean()),
    reason: v.optional(v.string()),
    by: v.optional(v.string()),
    createdAt: v.number(),
    closedAt: v.optional(v.number()),
  })
    .index('decision', ['decision'])
    .index('status', ['status'])
    .index('by', ['by']),
  blockedFiles: defineTable({
    /** The SHA-256 a removed image's record held, hex. */
    sha256: v.string(),
    decision: v.optional(v.id('reportDecisions')),
    at: v.number(),
  })
    .index('sha256', ['sha256'])
    .index('decision', ['decision']),
}

/** A job's status in the queue. */
export const vJobStatus = v.union(v.literal('queued'), v.literal('running'), v.literal('done'), v.literal('failed'), v.literal('canceled'))

/** How far a running job is: steps done of the total, and what it does now. */
export const vJobProgress = v.object({ done: v.number(), total: v.number(), label: v.optional(v.string()) })

/** What a running job's steps made (`JobMade` in `ai/jobs-policy.ts`): what a cancel charges a kind charged by output for. */
export const vJobMade = v.object({
  running: v.number(),
  steps: v.number(),
  reported: v.number(),
  width: v.number(),
})

/** A queued job's credit hold: the reservation `reserveCredits({ hold })` made, as plain data. */
export const vJobHold = v.object({
  externalId: v.string(),
  reserved: v.boolean(),
  meter: v.optional(v.string()),
  meterId: v.optional(v.string()),
  value: v.number(),
})

/** What a job's model calls used and cost, summed over its steps. */
export const vJobUsage = v.object({
  usd: v.optional(v.number()),
  input: v.number(),
  output: v.number(),
  cached: v.number(),
  models: v.array(v.string()),
})

/** An administrator's retune of a tier, over `backend/jobs.ts`. */
export const vTierOverride = v.object({
  perOwner: v.optional(v.number()),
  dedicated: v.optional(v.number()),
  budgetUnits: v.optional(v.number()),
})

/**
 * The generation queue (`backend.ai.defineQueue`, `nuxt-backend/ai`): each job and
 * where it stands, the queue's state an administrator changes without a
 * deploy, each model's adaptive limit, and each owner's budget windows. The
 * work itself runs on the app's Workflow component; these rows hold the
 * queue's policy around it.
 */
export const jobTables = {
  jobs: defineTable({
    /** The kind: the function name of its `jobs.define` export (`strips:render`). */
    kind: v.string(),
    args: v.any(),
    /** Who pays: the billing entity, fixed when the job joined. */
    owner: v.string(),
    /** The member who started it; for a guest job, the account that claimed it at sign-up. */
    userId: v.optional(v.string()),
    /** The API key that started it, by id, whose monthly cap its credits count against. */
    apiKey: v.optional(v.string()),
    /**
     * A guest job's visitor: the browser that started it signed out. It
     * keeps the guest rank and its visitor's count after its claim moves
     * `owner` and `userId` to the new account. Its owner is
     * `guest:<visitor>` until then.
     */
    visitor: v.optional(v.string()),
    status: vJobStatus,
    /** The effective tier (the better of the one it joined under and its owner's now) and its place in the list; past the list for none. */
    tier: v.optional(v.string()),
    rank: v.number(),
    /** When it joined, less its effective tier's head start: the lowest starts first. */
    score: v.number(),
    joinedAt: v.number(),
    startedAt: v.optional(v.number()),
    endedAt: v.optional(v.number()),
    /** A running job that shows no sign of life past this is failed by the stall sweep. */
    leaseUntil: v.optional(v.number()),
    meter: v.optional(v.string()),
    cost: v.number(),
    hold: v.optional(vJobHold),
    /** The budget window it counted in, and what it counted there. */
    budgetWindow: v.optional(v.number()),
    budgetCounted: v.number(),
    charged: v.boolean(),
    refunded: v.boolean(),
    /** When its charge began: from then on the hold is the charge's to settle or let go. */
    charging: v.optional(v.number()),
    /** What `job.charge` charged, for a kind charged by output (at most `cost`): what a refund gives back. */
    price: v.optional(v.number()),
    /** Put in line `{ free: true }`: it holds, charges and counts nothing. */
    free: v.optional(v.boolean()),
    /**
     * A charged job that ended owing its credits back: `pending` while its
     * refund is tried (the latest try due at `refundAt`), `given_up` after
     * the last one failed. Cleared once refunded.
     */
    refundOwed: v.optional(v.union(v.literal('pending'), v.literal('given_up'))),
    refundAt: v.optional(v.number()),
    workflowId: v.optional(v.string()),
    /** Attempts of its steps, the throttled ones included. */
    attempts: v.number(),
    progress: v.optional(vJobProgress),
    /** What its steps made so far. Absent until its first one starts. */
    made: v.optional(vJobMade),
    result: v.optional(v.any()),
    /** Why it failed, as a catalog error payload: what the person sees. */
    error: v.optional(v.any()),
    /** The provider's own text for its last failed attempt, cut to 500 characters: for administrators. */
    lastError: v.optional(v.string()),
    usage: v.optional(vJobUsage),
    /** A failed job, for an administrator to retry or discard. */
    deadLetter: v.optional(v.boolean()),
    /** How often an administrator put it back in line. */
    retries: v.number(),
    /** A running job's cancel: who asked, and whether its credits go back. */
    cancel: v.optional(v.object({ by: v.string(), refund: v.boolean() })),
  })
    .index('by_status_and_score', ['status', 'score'])
    // Each owner's waiting jobs in score order: the line read owner by owner past one owner's backlog.
    .index('by_status_and_owner_and_score', ['status', 'owner', 'score'])
    // Each tier's waiting jobs in score order: the ones its dedicated slots are kept for, however long the line ahead of them.
    .index('by_status_and_rank_and_score', ['status', 'rank', 'score'])
    .index('by_owner_and_status', ['owner', 'status'])
    .index('by_userId', ['userId'])
    .index('by_visitor_and_status', ['visitor', 'status'])
    .index('by_workflowId', ['workflowId'])
    // The refunds under way, the longest unanswered first: what the sweep tries again.
    .index('by_refundOwed_and_refundAt', ['refundOwed', 'refundAt'])
    .index('by_deadLetter_and_endedAt', ['deadLetter', 'endedAt'])
    .index('by_status_and_endedAt', ['status', 'endedAt']),
  /**
   * A browser's used guest tries: its guest jobs that ended done, counted
   * as they end, so a try stays used for the visitor cookie's year after
   * the job's own record is pruned (30 days after it ends). Kept a year
   * after the last try. The account that claimed the visitor's jobs at
   * sign-up is named, so its erasure removes the count.
   */
  guestTries: defineTable({
    visitor: v.string(),
    done: v.number(),
    lastAt: v.number(),
    userId: v.optional(v.string()),
  })
    .index('by_visitor', ['visitor'])
    .index('by_userId', ['userId'])
    .index('by_lastAt', ['lastAt']),
  jobQueue: defineTable({
    paused: v.boolean(),
    /** The administrator's concurrency, over `backend/jobs.ts`. */
    concurrency: v.optional(v.number()),
    tiers: v.record(v.string(), vTierOverride),
    /** The average length of recent finished jobs, in ms. */
    averageMs: v.optional(v.number()),
    /** The tiers as `backend/jobs.ts` names them, kept so a plan change re-tiers waiting jobs here. */
    plan: v.optional(v.array(v.object({ name: v.string(), feature: v.optional(v.string()), headStart: v.number() }))),
    /** The app's `jobs:runQueue`, as a function handle: the sweep wakes it to fail stalled jobs and fill free slots. */
    wake: v.optional(v.string()),
    /** When the queue's next sweep is due. Past or absent: none is on its way, and the next job arms one. */
    sweepAt: v.optional(v.number()),
    /** The owner at whom the last pick ran out of reads, going owner by owner past a long line: the next goes on from there. */
    walked: v.optional(v.string()),
  }),
  // The next starts of the line, one row a pick writes: everyone who waits
  // reads their place from it, never the line itself.
  jobStarts: defineTable({
    starts: v.array(v.object({ jobId: v.string(), at: v.optional(v.number()), held: v.optional(v.literal(true)) })),
  }),
  jobModels: defineTable({
    model: v.string(),
    perMinute: v.number(),
    min: v.number(),
    max: v.number(),
    last429At: v.optional(v.number()),
    grewAt: v.optional(v.number()),
    cleanStreak: v.number(),
    count429: v.number(),
  })
    .index('by_model', ['model']),
  jobBudgets: defineTable({
    owner: v.string(),
    windowStart: v.number(),
    used: v.number(),
  })
    .index('by_owner_and_windowStart', ['owner', 'windowStart']),
}
