import { createFunctionHandle, type FunctionReference, type GenericActionCtx, type GenericDataModel, type GenericQueryCtx, makeFunctionReference, paginationOptsValidator, type RegisteredAction, type RegisteredMutation, type RegisteredQuery } from 'convex/server'
import { v } from 'convex/values'
import { callerKey, identityOf, isCallerKey, programOf } from '../core/caller.js'
import { vCampaignTouch, vRecordedEvent, vSourceView } from '../components/backend/schema.js'
import type { Activation, ActivationLookup, ActivationTask } from './activation.js'
import { DEFAULT_ADMIN_ROLES, IMPERSONATED_BY_CLAIM, RUN_HOOKS_FUNCTION } from '../core/constants.js'
import { backendError } from '../core/errors.js'
import { type AppEventType, type BackendEventData, type BackendEventType, type EventDeliveries, eventProblem, type EventRow, type LateRecord } from './catalog.js'
import { type Campaign, isEventKind, SOURCE_DETAIL_MAX } from './funnel.js'
import { whereExported } from '../core/function-names.js'
import { logBackend } from '../core/log.js'
import type { NotificationPlan, NotifyEvent } from '../email/notifications/rules.js'
import { type AdapterFindOne, createAccessReads } from '../core/policy.js'
import { callerId, packagedBuilders, type PackagedRateLimiter } from '../core/packaged.js'
import { vActivationView, vAuditPage } from './validators.js'

// The shared event path, for the app: one call records an event on the
// audit trail, and the trail reads back as three pages of activity.

/** The activation checklist: `defineActivation` declares it, `defineBackend({ events: { checklist } })` serves it. */
export { defineActivation } from './activation.js'
/** The UTM values of a campaign link, as `recordSource` takes them. */
export type { Campaign } from './funnel.js'
export type { Activation, ActivationTask } from './activation.js'

export type {
  AppEventType,
  BackendEventData,
  BackendEventType,
  EventDeliveries,
} from './catalog.js'

/**
 * The event the `'event:recorded'` hook receives: the row as recorded, with
 * its id and when it happened (epoch ms). Use it as the `args` of a function
 * the hook hands it to: `internalMutation({ args: { event: vBackendEvent }, handler })`.
 */
export const vBackendEvent = vRecordedEvent

/** An event as the `'event:recorded'` hook receives it ({@link vBackendEvent}). */
export type BackendEvent = typeof vBackendEvent.type

/** Who acted, when the event says it rather than the caller's identity. */
export interface BackendEventActor {
  /** The account that acted, or `key:<id>` for an API key. */
  userId: string
  /** The administrator behind an impersonated session, when one acted as `userId`. */
  impersonatorId?: string
}

/** One event to record. */
export interface BackendEventInput<T extends BackendEventType | AppEventType> {
  /** A kind the package records, or one of your own under `app.`: `app.project_archived`. */
  type: T
  /**
   * Who acted. Left out, it is the caller's identity: the account, the
   * administrator impersonating it, from the token's claims. `null` for the app itself (a webhook, a job).
   */
  actor?: BackendEventActor | null
  /**
   * The account the event is about, whose own activity lists it. Left out,
   * it is the actor's; `null` for none.
   */
  subjectId?: string | null
  /** The workspace it happened in, whose activity lists it. A workspace kind requires it. */
  entityId?: string
  /** The thing acted on: a project's id, a passkey's, an invitation's. Never an address. */
  targetId?: string
  /**
   * The kind's own fields (a package kind's are typed and checked); for a
   * kind of your own, at most 16 flat values. Never an address, a name or a
   * secret: rows are kept for a year.
   */
  data?: BackendEventData<T>
}

/** What recording an event gives back: the row's id, and what the event derives by the channel matrix. */
export interface RecordedEventResult {
  id: string
  deliveries: EventDeliveries
}

/** Someone an activity entry names, as its reader may know them. */
export interface AuditParty {
  /**
   * `you`: the reader. `user`: another account, by its name.
   * `key`: one of the workspace's API keys, by its name.
   * `agent`: an AI assistant someone connected, by its name.
   * `administrator`: an administrator, unnamed to the account they acted on.
   * `app`: nobody signed in (a webhook, a job). `erased`: an account since
   * erased.
   */
  kind: 'you' | 'user' | 'key' | 'agent' | 'administrator' | 'app' | 'erased'
  /** The account's id, or `key:` and the key's, or `agent:` and the connection's. An erased account's is a random mark that says nothing about it and tells it from another; `null` for `administrator` and `app`. */
  id: string | null
  name: string | null
}

/** One entry of a page of activity. */
export interface AuditEntry {
  id: string
  type: string
  /** When it happened, epoch ms: when it was recorded, or, for a billing change whose effects ran late, when the change was. */
  at: number
  /** Who acted. */
  actor: AuditParty
  /** The account it is about. */
  subject: AuditParty | null
  /** The workspace it happened in, by its name now. */
  workspace: { id: string, name: string | null } | null
  /** An administrator acted for the account, in a session they opened as it. */
  impersonated: boolean
  /** The thing acted on. */
  targetId: string | null
  /** The kind's own fields. */
  data: Record<string, string | number | boolean | string[]>
}

/** A page of activity, newest first. */
export interface AuditPage {
  page: AuditEntry[]
  isDone: boolean
  continueCursor: string
}

/** The reads behind `useAuditLog`, re-exported by `backend/backend.ts`. */
export interface AuditApi {
  /** Run the app's `'event:recorded'` hook for one event: the trail schedules it, for an app that declares the hook. */
  runHooks: RegisteredAction<'internal', { event: BackendEvent }, Promise<null>>
  /** The caller's own activity: what happened to their account, and in it. `null` for a caller who has none to read (signed out). */
  listActivity: RegisteredQuery<'public', { paginationOpts: PaginationArgs }, Promise<AuditPage | null>>
  /** The active workspace's activity, for its owners and admins (`workspaceRoles`), read fresh. `null` for anyone else. */
  listWorkspaceActivity: RegisteredQuery<'public', { paginationOpts: PaginationArgs }, Promise<AuditPage | null>>
  /** Every event, for the app's administrators (`adminRoles` and `adminUserIds`), in person. Refused (`forbidden`) to anyone else. */
  listAdminActivity: RegisteredQuery<'public', { paginationOpts: PaginationArgs }, Promise<AuditPage>>
  /**
   * The activation checklist as the caller reads it: each task with whether its event landed, the progress and whether it was dismissed. `null` when nobody is signed in; with no `checklist` set up, a view with no tasks. While an administrator visits the account, the progress reads but `readOnly` is `true`.
   */
  getActivation: RegisteredQuery<'public', Record<string, never>, Promise<Activation | null>>
  /** Dismiss the activation checklist for the caller. Refused as `forbidden` (reason `impersonating`) for an administrator's visit. */
  dismissActivation: RegisteredMutation<'public', Record<string, never>, Promise<null>>
  /**
   * Whether the caller was asked how they heard about the app, with their
   * answer and first campaign: what `<HowDidYouHear>` reads so nobody is
   * asked twice. `null` when nobody is signed in.
   */
  getSource: RegisteredQuery<'public', Record<string, never>, Promise<Source | null>>
  /**
   * Record how the caller found the app: `answer` (an option's name, or
   * `null` for "Skip", once), `detail` (an "Other" answer's own words) and
   * `touch` (the UTM values of the campaign link they arrived through, kept
   * as their first within a day of their sign-up). Refused as
   * `unauthenticated` for nobody signed in, and as `forbidden`
   * (`impersonating`) for an administrator's visit: it is the person's own.
   */
  recordSource: RegisteredMutation<'public', { answer?: string | null, detail?: string, touch?: Campaign }, Promise<Source>>
}

/** Where a person stands with "How did you hear about us?". */
export interface Source {
  /** They answered or skipped it: it is not asked again. */
  asked: boolean
  /** Their answer's name; `null` for none or a skip. */
  answer: string | null
  /** The first campaign they arrived through; `null` for none. */
  campaign: string | null
}

/** A page request, as `paginationOptsValidator` takes it. */
type PaginationArgs = typeof paginationOptsValidator.type

/** What records an event: a mutation or an action ctx (an HTTP action's too). */
export interface AuditCtx {
  runMutation: GenericActionCtx<GenericDataModel>['runMutation']
  auth: GenericActionCtx<GenericDataModel>['auth']
}

/** The shared event path for one app: `backend.events`, from the `events` key of `defineBackend`. */
export interface Audit {
  /**
   * Record one event on the audit trail, in the caller's transaction when
   * the caller is a mutation: its row, one log line naming only its type
   * and id, and the `'event:recorded'` hook, scheduled once it commits. Refuses an event the
   * catalog does not allow (`invalid_input`, the field named).
   */
  recordBackendEvent: <T extends BackendEventType | AppEventType>(ctx: AuditCtx, event: BackendEventInput<T>) => Promise<RecordedEventResult>
  /**
   * The audit trail's part of an account's erasure: the account's own
   * record is removed (its personal workspace's with it), and its id becomes
   * a pseudonym in the rows that stay: a workspace's trail, what it did to
   * someone else, and every row an administrator took part in, which no
   * deletion removes. The auth layer runs it when an account is deleted.
   */
  forgetSubject: (ctx: Pick<AuditCtx, 'runMutation'>, userId: string) => Promise<void>
  /** The functions `backend/backend.ts` deploys. */
  api: AuditApi
}

/**
 * The trail a domain of the package records on: {@link Audit.recordBackendEvent},
 * and `forward`, the handle of what runs the app's `'event:recorded'` hook,
 * for a component function that records an event by itself (the AI spend
 * limit, an erasure that stopped). `undefined` with no hook: nothing is scheduled then.
 */
export type EventTrail = Pick<Audit, 'recordBackendEvent'> & { forward?: () => Promise<string | undefined> }

export interface SetupAuditOptions {
  /** The app's `'event:recorded'` hook. Without one, recording an event schedules nothing. @internal */
  onEvent?: (ctx: GenericActionCtx<GenericDataModel>, event: BackendEvent) => unknown
  /**
   * The inbox (the notifications domain), so an event of your own that its `notify`
   * names reaches the people it is about as it is recorded, and email and
   * push notifications go out through its `runDelivery`. The
   * package's own kinds reach the inbox without it.
   */
  notifications?: { plan: (event: NotifyEvent) => NotificationPlan | null, deliver?: () => Promise<string | undefined> }
  /** The workspace roles that read a workspace's activity (`listWorkspaceActivity`). Default `['owner', 'admin']`. */
  workspaceRoles?: string[]
  /** The app-wide roles that read every event (`listAdminActivity`), read fresh. Default `['admin']`. */
  adminRoles?: readonly string[]
  /** The accounts that read every event by id, whatever their role. */
  adminUserIds?: readonly string[]
  /**
   * The activation checklist `defineActivation` declares: three to seven
   * first tasks, each done when its event is recorded for the person.
   * `getActivation` serves it to `useActivation` and `<ActivationChecklist>`.
   */
  checklist?: readonly ActivationTask[]
  /**
   * The event kind that says a person got value from the app: the growth
   * funnel's activation step, recorded once per account as
   * `account.activated`, which starts the `reviewAsk` lifecycle email. One
   * of yours (`app.strip_published`) or one the package records. Default:
   * the account's first event of the app's own (`app.*`). An event
   * recorded while an administrator acts as the account never counts.
   */
  activation?: string
  /** The backend's one rate limiter: `dismissActivation` and `recordSource` spend its `write` limit. */
  rateLimiter?: PackagedRateLimiter
}

/** The `backend` component as the audit trail reads it. */
export interface AuditComponents {
  backend: unknown
}

interface AuditRefs {
  audit: {
    record: FunctionReference<'mutation', 'internal', { event: EventRow, forward?: string, notify?: NotificationPlan, deliver?: string, late?: LateRecord }, RecordedEventResult>
    list: FunctionReference<'query', 'internal', { view: unknown, paginationOpts: PaginationArgs }, AuditPage>
    forgetSubject: FunctionReference<'mutation', 'internal', { userId: string }, null>
    firstEvents: FunctionReference<'query', 'internal', { userId: string, workspaceId?: string, tasks: ActivationLookup[] }, Array<{ key: string, at: number | null }>>
  }
  funnel: {
    source: FunctionReference<'query', 'internal', { userId: string }, Source>
    recordSource: FunctionReference<'mutation', 'internal', { userId: string, answer?: string | null, detail?: string, touch?: Campaign }, Source>
  }
  onboarding: {
    marks: FunctionReference<'query', 'internal', { userId: string }, { onboardedAt: number | null, activationDismissedAt: number | null }>
    dismissActivation: FunctionReference<'mutation', 'internal', { userId: string }, number | null>
  }
  adapter: { findOne: AdapterFindOne }
}

/** The default `workspaceRoles`: who manages a workspace. */
const WORKSPACE_ROLES = ['owner', 'admin']

/** Who acted: the program a call is made by, or, from the caller's token, the account and the administrator impersonating it. */
async function actorOf(ctx: AuditCtx): Promise<BackendEventActor | null> {
  const program = programOf(ctx)
  if (program) return { userId: callerKey(program) }
  const identity = await identityOf(ctx)
  if (!identity) return null
  const claims = identity as unknown as Record<string, unknown>
  const impersonatorId = claims[IMPERSONATED_BY_CLAIM]
  return {
    userId: identity.subject,
    ...(typeof impersonatorId === 'string' ? { impersonatorId } : {}),
  }
}

/**
 * The account an event is about when it names none: whoever acted. What an
 * assistant did is about the person it acts for, who reads it in their own
 * activity; what an API key did is about no account.
 */
function aboutOf(ctx: AuditCtx, actor: BackendEventActor | null): string | undefined {
  if (!actor) return undefined
  if (!isCallerKey(actor.userId)) return actor.userId
  const program = programOf(ctx)
  return program?.kind === 'agent' && callerKey(program) === actor.userId ? program.userId : undefined
}

/** The row an input becomes: every id resolved, and nothing left `undefined`. */
function rowOf(ctx: AuditCtx, event: BackendEventInput<BackendEventType | AppEventType>, actor: BackendEventActor | null): EventRow {
  const subjectId = event.subjectId === undefined ? aboutOf(ctx, actor) : event.subjectId ?? undefined
  const fields: EventRow = {
    type: event.type,
    actorId: actor?.userId,
    impersonatorId: actor?.impersonatorId,
    subjectId,
    entityId: event.entityId,
    targetId: event.targetId,
    data: event.data as EventRow['data'],
  }
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined)) as unknown as EventRow
}

/**
 * The shared event path: record an event of the package's catalog or of
 * your own, read the activity trail back, and hear of every event.
 *
 * Every sign-in and sign-out, passkey and email change, signed-out device,
 * workspace invitation, membership and role change, administrator
 * impersonation is recorded already; add your own with
 * `recordBackendEvent`. Rows are kept 365 days.
 *
 * @example
 * ```ts [backend/backend.ts]
 * import { defineBackend } from 'nuxt-backend/server'
 * import { config } from './config.generated'
 *
 * export const backend = defineBackend({
 *   ...config,
 *   events: { activation: 'app.strip_published' },
 * })
 * ```
 */
export function setupAudit(components: AuditComponents, options: SetupAuditOptions = {}): Audit & EventTrail {
  const refs = components.backend as AuditRefs
  const reads = createAccessReads(refs.adapter.findOne)
  const workspaceRoles = options.workspaceRoles ?? WORKSPACE_ROLES
  const fn = packagedBuilders({ components: components as never, administrators: { roles: options.adminRoles ?? DEFAULT_ADMIN_ROLES, userIds: options.adminUserIds ?? [] }, rateLimiter: options.rateLimiter })
  if (options.activation !== undefined && !isEventKind(options.activation)) {
    throw new TypeError(`[nuxt-backend] defineBackend({ events }): \`activation\` ${options.activation} is no event kind: one of yours under \`app.\` (app.strip_published), or one the package records.`)
  }
  const activation = options.activation
  // A handle names the function, so one per isolate does.
  let handle: Promise<string> | undefined

  /**
   * The handle of `runHooks`, which the trail schedules; none without the hook. A
   * handle that cannot be made is logged and tried again on the next event,
   * which is recorded all the same.
   */
  async function forward(type = 'An event'): Promise<string | undefined> {
    if (!options.onEvent) return undefined
    try {
      return await (handle ??= createFunctionHandle(makeFunctionReference<'action'>(RUN_HOOKS_FUNCTION)))
    }
    catch (error) {
      handle = undefined
      logBackend('warn', 'audit.forward_failed', `${type} is recorded, and the app's event:recorded hook does not hear of it: ${whereExported(RUN_HOOKS_FUNCTION)}.`, error)
      return undefined
    }
  }

  const recordBackendEvent: Audit['recordBackendEvent'] = async (ctx, event, late?: LateRecord) => {
    const actor = event.actor === undefined ? await actorOf(ctx) : event.actor
    const row = rowOf(ctx, event as BackendEventInput<BackendEventType | AppEventType>, actor)
    const problem = eventProblem(row)
    if (problem) throw backendError('invalid_input', { field: problem.field, reason: problem.reason }, `[nuxt-backend] recordBackendEvent: ${problem.field} must be ${problem.reason}.`)
    const forwardTo = await forward(row.type)
    const notify = options.notifications?.plan(row)
    // Email and push notifications go through the app's runDelivery, by its handle.
    const deliver = await options.notifications?.deliver?.()
    return ctx.runMutation(refs.audit.record, { event: row, ...(forwardTo ? { forward: forwardTo } : {}), ...(notify ? { notify } : {}), ...(deliver ? { deliver } : {}), ...(activation ? { activation } : {}), ...(late ? { late } : {}) })
  }

  /** The caller's token claims: the policy let a signed-in caller through. */
  async function claimsOf(ctx: GenericQueryCtx<GenericDataModel>): Promise<Record<string, unknown>> {
    return ((await identityOf(ctx)) ?? {}) as Record<string, unknown>
  }

  const page = (ctx: GenericQueryCtx<GenericDataModel>, view: unknown, paginationOpts: PaginationArgs) =>
    ctx.runQuery(refs.audit.list, { view, paginationOpts })

  const listActivity = fn.query('listActivity', {
    policy: { access: 'user' },
    args: { paginationOpts: paginationOptsValidator },
    returns: v.union(vAuditPage, v.null()),
    handler: async (ctx, { paginationOpts }) => page(ctx, { kind: 'subject', userId: await callerId(ctx) }, paginationOpts),
  })

  // The active workspace's, its membership read fresh: a member removed or
  // demoted since their token was minted reads nothing.
  const listWorkspaceActivity = fn.query('listWorkspaceActivity', {
    policy: { access: 'member', roles: workspaceRoles },
    args: { paginationOpts: paginationOptsValidator },
    returns: v.union(vAuditPage, v.null()),
    handler: async (ctx, { paginationOpts }) => {
      const workspaceId = (await claimsOf(ctx)).activeOrganizationId as string
      return page(ctx, { kind: 'workspace', workspaceId, viewerId: await callerId(ctx) }, paginationOpts)
    },
  })

  // Every event, for an administrator whose role is read fresh, in person,
  // held on a sandbox to the package's admin rule (a passkey-only account,
  // signed in to this session with a passkey).
  const listAdminActivity = fn.query('listAdminActivity', {
    policy: { access: 'admin' },
    args: { paginationOpts: paginationOptsValidator },
    returns: vAuditPage,
    handler: async (ctx, { paginationOpts }) => page(ctx, { kind: 'all', viewerId: await callerId(ctx) }, paginationOpts),
  })

  // What the trail schedules for an app that declares the hook: one action
  // per event, in a run of its own, so a hook that throws fails nothing else.
  const runHooks = fn.action('runHooks', {
    policy: { access: 'internal' },
    args: { event: vBackendEvent },
    returns: v.null(),
    handler: async (ctx, { event }): Promise<null> => {
      await options.onEvent?.(ctx, event)
      return null
    },
  })

  const checklist = options.checklist

  // The checklist as its caller reads it. An administrator's visit reads the
  // account's progress (the token's subject is the account) and is told it
  // is read-only; nobody signed in reads nothing, and an app with no checklist no tasks.
  const getActivation = fn.query('getActivation', {
    policy: { access: 'user' },
    args: {},
    returns: v.union(vActivationView, v.null()),
    handler: async (ctx): Promise<Activation> => {
      const userId = await callerId(ctx)
      const claims = await claimsOf(ctx)
      const active = claims.activeOrganizationId
      const readOnly = typeof claims[IMPERSONATED_BY_CLAIM] === 'string'
      // An app with no checklist has no tasks to list; nothing is read.
      if (!checklist) return { tasks: [], done: 0, total: 0, progress: 0, isComplete: false, isDismissed: false, readOnly }
      // The active workspace's tasks, for a member read fresh: one removed
      // since their token was minted reads them open.
      const workspaceId = typeof active === 'string' && active && await reads.memberRole(ctx, userId, active) ? active : undefined
      const [marks, firsts] = await Promise.all([
        ctx.runQuery(refs.onboarding.marks, { userId }),
        ctx.runQuery(refs.audit.firstEvents, {
          userId,
          ...(workspaceId ? { workspaceId } : {}),
          tasks: checklist.map(task => ({ key: task.key, kind: task.done, scope: task.scope ?? 'person' })),
        }),
      ])
      const at = new Map(firsts.map(first => [first.key, first.at]))
      const tasks = checklist.map((task) => {
        const doneAt = at.get(task.key) ?? null
        return { key: task.key, label: task.label, to: task.to ?? null, scope: task.scope ?? 'person', done: doneAt !== null, doneAt }
      })
      const done = tasks.filter(task => task.done).length
      return {
        tasks,
        done,
        total: tasks.length,
        progress: tasks.length ? done / tasks.length : 0,
        isComplete: done === tasks.length,
        isDismissed: marks.activationDismissedAt !== null,
        readOnly,
      }
    },
  })

  // The person's own: an administrator's visit may not dismiss it for them.
  const dismissActivation = fn.mutation('dismissActivation', {
    policy: { access: 'user', sensitive: true },
    args: {},
    returns: v.null(),
    handler: async (ctx) => {
      if (checklist) await ctx.runMutation(refs.onboarding.dismissActivation, { userId: await callerId(ctx) })
      return null
    },
  })

  const getSource = fn.query('getSource', {
    policy: { access: 'user' },
    args: {},
    returns: v.union(vSourceView, v.null()),
    handler: async ctx => ctx.runQuery(refs.funnel.source, { userId: await callerId(ctx) }),
  })

  // The person's own answer and the link they came through: an
  // administrator's visit may not answer for them, and nobody signed in has no account to attribute.
  const recordSource = fn.mutation('recordSource', {
    policy: { access: 'user', sensitive: true },
    args: {
      answer: v.optional(v.union(v.string(), v.null())),
      detail: v.optional(v.string()),
      touch: v.optional(vCampaignTouch),
    },
    returns: vSourceView,
    handler: async (ctx, { answer, detail, touch }) => {
      if (detail !== undefined && detail.length > SOURCE_DETAIL_MAX * 4) throw backendError('invalid_input', { field: 'detail' }, '[nuxt-backend] recordSource: the answer is too long.')
      return ctx.runMutation(refs.funnel.recordSource, {
        userId: await callerId(ctx),
        ...(answer !== undefined ? { answer } : {}),
        ...(detail !== undefined ? { detail } : {}),
        ...(touch ? { touch } : {}),
      })
    },
  })

  return {
    recordBackendEvent,
    forward: () => forward(),
    forgetSubject: async (ctx, userId) => {
      await ctx.runMutation(refs.audit.forgetSubject, { userId })
    },
    api: { listActivity, listWorkspaceActivity, listAdminActivity, getActivation, dismissActivation, getSource, recordSource, runHooks } as unknown as AuditApi,
  }
}
