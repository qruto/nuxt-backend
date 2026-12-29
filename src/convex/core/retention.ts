import {
  type Crons,
  type DocumentByName,
  type FieldTypeFromFieldPath,
  type GenericDataModel,
  type GenericDocument,
  type GenericMutationCtx,
  type IndexNames,
  makeFunctionReference,
  type MutationBuilder,
  type NamedIndex,
  type NamedTableInfo,
  type RegisteredMutation,
  type TableNamesInDataModel,
} from 'convex/server'
import { v, type Value } from 'convex/values'
import { logBackend } from './log.js'
import type { CronSchedule } from './monitoring/envelope.js'

/** Rows one batch deletes when the rule says nothing. */
export const DEFAULT_RETENTION_BATCH = 100

/** The index every table has, in order of creation, and its field. */
const CREATION_TIME_INDEX = 'by_creation_time'
const CREATION_TIME = '_creationTime'

/** An index's fields as its name lists them: without the `_creationTime` Convex ends every other index with. */
type NamedFields<Fields extends readonly string[]> = Fields extends readonly [infer First extends string, ...infer Rest extends string[], '_creationTime'] ? [First, ...Rest] : Fields

/** What a rule matches, for each field of the index that can be its time: a number, or one that may be missing. The fields before it are matched, all of them. */
type MatchBefore<Row extends GenericDocument, Fields extends readonly string[], Before = unknown>
  = Fields extends readonly [infer Field extends string, ...infer Rest extends string[]]
    ? | ([FieldTypeFromFieldPath<Row, Field>] extends [number | undefined] ? (unknown extends Before ? { match?: Record<string, never> } : { match: Before & { [F in Field | Rest[number]]?: never } }) : never)
    | MatchBefore<Row, Rest, Before & { [F in Field]: FieldTypeFromFieldPath<Row, F> }>
    : never

/** The `match` of a rule: equal values for the index's leading fields, in the index's order, up to the one that holds the time. */
type RetentionMatch<DM extends GenericDataModel, T extends TableNamesInDataModel<DM>, I extends IndexNames<NamedTableInfo<DM, T>>>
  = number extends NamedIndex<NamedTableInfo<DM, T>, I>['length']
    // A data model with no schema behind it names no fields.
    ? { match?: Record<string, Value | undefined> }
    : MatchBefore<DocumentByName<DM, T>, NamedFields<NamedIndex<NamedTableInfo<DM, T>, I>>>

/** What a pass reports: the rows it deleted, and whether rows past the age are left for the next batch. */
export interface RetentionResult {
  /** The rows this batch deleted. */
  deleted: number
  /** Whether the batch left rows past the age: the pass has scheduled its next batch. */
  more: boolean
}

/** What a rule's internal mutation takes. */
export type RetentionArgs = {
  /** The pass's clock, in epoch milliseconds: the current time by default. A test passes it to move time without fake timers. */
  now?: number
}

/** The options of `backend.retention.define`. */
export interface RetentionOptions<
  DM extends GenericDataModel,
  T extends TableNamesInDataModel<DM>,
  I extends IndexNames<NamedTableInfo<DM, T>>,
> {
  /** The rule's own function path, as `npx convex run` takes it, such as `'retention:pruneDrafts'`. A batch that leaves rows behind schedules it again. */
  fn: string
  /** The table to prune. Its rows are typed from your schema. */
  table: T
  /**
   * The index to read through, named by its fields as Convex's guidelines
   * ask (`by_status_and_updatedAt`): the rule reads the fields from the
   * name. The field after any `match` fields holds the time; `by_creation_time`
   * uses `_creationTime`.
   */
  index: I
  /**
   * Equal values for the index's leading fields, in the index's order: every
   * field before the rule's time, which is `v.number()` or
   * `v.optional(v.number())`.
   */
  match?: { [F in NamedIndex<NamedTableInfo<DM, T>, I>[number]]?: FieldTypeFromFieldPath<DocumentByName<DM, T>, F & string> }
  /** How old a row may get, in milliseconds, on the index's time field. `0` deletes a row once that time has passed, for an `expiresAt` field. */
  ttl: number
  /** Rows per transaction. Lower it for large rows or a heavy `onDelete`. Defaults to 100. */
  batch?: number
  /** Runs before each row is deleted, in the same transaction. */
  onDelete?: (ctx: GenericMutationCtx<DM>, row: DocumentByName<DM, T>) => void | Promise<void>
  /**
   * When the rule runs: `every` an interval, or on a `cron` expression
   * (five fields, UTC). `backend.retention.schedule(crons, rules)`
   * in `backend/crons.ts` starts every rule that has one. Without it, start the
   * rule from a cron of your own.
   */
  schedule?: CronSchedule
}

/** Each scheduled rule's own function path and schedule, by the mutation `backend.retention.define` returned. */
const schedules = new WeakMap<object, { fn: string, schedule: CronSchedule }>()

/** The query builder and index range, with the index and its fields named at run time: the types above check them against the schema. */
interface ByIndex<Row> {
  withIndex: (index: string, range: (q: IndexRangeLoose) => IndexRangeLoose) => { take: (count: number) => Promise<Array<Row & { _id: never }>> }
}
interface IndexRangeLoose {
  eq: (field: string, value: unknown) => IndexRangeLoose
  gte: (field: string, value: number) => IndexRangeLoose
  lt: (field: string, value: number) => IndexRangeLoose
}

/** The fields a name like `by_status_and_updatedAt` stands for. */
function fieldsOfIndex(index: string): string[] {
  if (index === CREATION_TIME_INDEX) return [CREATION_TIME]
  const named = /^by_(.+)$/.exec(index)?.[1]
  return named ? named.split('_and_') : []
}

/** A schedule as a rule takes it: exactly one of `every` or `cron`. */
function checkSchedule(rule: string, schedule: unknown): void {
  const given = schedule as { every?: unknown, cron?: unknown } | null
  const every = given?.every !== undefined && typeof given.every === 'object' && given.every !== null
  const cron = typeof given?.cron === 'string' && given.cron.trim() !== ''
  if (!given || typeof given !== 'object' || every === cron) {
    throw new TypeError(`[nuxt-backend] ${rule}: "schedule" is \`{ every: { hours: 24 } }\` or \`{ cron: '10 3 * * *' }\` (UTC), one of the two.`)
  }
}

/** What a rule's options must satisfy, checked when the module loads so a deploy refuses a broken rule. */
function checkRule(options: { fn: string, table: string, index: string, match?: Record<string, unknown>, ttl: number, batch?: number, schedule?: unknown }): { matched: Array<[string, unknown]>, timeField: string, batch: number } {
  const rule = `backend.retention.define (${options.fn})`
  if (options.schedule !== undefined) checkSchedule(rule, options.schedule)
  if (!/^[\w./-]+:\w+$/.test(options.fn)) {
    throw new TypeError(`[nuxt-backend] ${rule}: "fn" is the rule's own function path as \`npx convex run\` takes it, such as 'retention:pruneDrafts'.`)
  }
  if (typeof options.ttl !== 'number' || !Number.isFinite(options.ttl) || options.ttl < 0) {
    throw new TypeError(`[nuxt-backend] ${rule}: "ttl" is a number of milliseconds from 0, such as 30 * DAY.`)
  }
  const batch = options.batch ?? DEFAULT_RETENTION_BATCH
  if (!Number.isInteger(batch) || batch < 1) {
    throw new TypeError(`[nuxt-backend] ${rule}: "batch" is a whole number of rows from 1.`)
  }
  const fields = fieldsOfIndex(options.index)
  const matched = Object.entries(options.match ?? {})
  const leading = fields.slice(0, matched.length)
  const timeField = fields[matched.length]
  if (!timeField || matched.some(([field], position) => field !== leading[position])) {
    const expected = matched.length ? `by_${[...matched.map(([field]) => field), 'updatedAt'].join('_and_')}` : 'by_updatedAt'
    throw new TypeError(`[nuxt-backend] ${rule}: the rule reads the fields of "${options.index}" from its name, and \`match\` (${matched.map(([field]) => field).join(', ') || 'none'}) must be its leading fields, in order, followed by the time field. Name the index by its fields, such as "${expected}".`)
  }
  return { matched, timeField, batch }
}

/**
 * Delete a table's rows once they pass an age, a batch per transaction,
 * until none is left. Returns the rule's internal mutation: export it from
 * a file in `backend/`, and give it a `schedule` that
 * {@link scheduleRetention} starts from `backend/crons.ts` (or start it
 * from a cron of your own: `crons.cron(..., internal.retention.pruneDrafts, {})`).
 *
 * A pass fixes its cutoff when it starts (the current time minus `ttl`), so
 * it always ends: each batch reads up to `batch` rows older than the cutoff
 * through `index`, runs `onDelete` for each and deletes it, all in one
 * transaction, and a batch that leaves rows behind schedules the next one
 * through the rule's own `fn`, carrying the same clock. A batch that throws
 * rolls back, ends the pass and logs `retention.batch_failed` with the table
 * and the row; the next pass retries from the same oldest rows.
 *
 * It writes through `builders.internalMutation` of `defineBackend` where the
 * app sets one: when an aggregate counts the table, that is the
 * trigger-wrapped builder, so a pruned row leaves the count too.
 *
 * The mutation takes an optional `{ now }` (epoch milliseconds) and returns
 * `{ deleted, more }`.
 *
 * @guarantee A pass ends: its cutoff is fixed when it starts.
 * @guarantee `onDelete` and the delete of its row are one transaction: both happen or neither does.
 * @guarantee Rows are read through an index, never scanned, so a batch reads at most `batch + 1` rows.
 * @guarantee A row whose time field is missing goes first, on the first pass.
 * @guarantee Only a number is a time: a row that holds `null`, a `bigint` or a string there is never deleted.
 *
 * @throws TypeError when `fn`, `ttl`, `batch`, `index` or `schedule` is malformed, as the module loads.
 *
 * @example
 * ```ts
 * // backend/retention.ts
 * import { DAY } from 'nuxt-backend/server'
 * import { backend } from './backend'
 *
 * export const pruneDrafts = backend.retention.define({
 *   fn: 'retention:pruneDrafts',
 *   table: 'strips',
 *   index: 'by_status_and_updatedAt',
 *   match: { status: 'draft' },
 *   ttl: 30 * DAY,
 *   schedule: { cron: '20 3 * * *' },
 * })
 * ```
 */
export function defineRetention<
  DM extends GenericDataModel,
  T extends TableNamesInDataModel<DM>,
  I extends IndexNames<NamedTableInfo<DM, T>>,
>(
  internalMutation: MutationBuilder<DM, 'internal'>,
  options: RetentionOptions<DM, T, I> & RetentionMatch<DM, T, I>,
): RegisteredMutation<'internal', RetentionArgs, Promise<RetentionResult>> {
  const { fn, table, onDelete } = options
  const { matched, timeField, batch } = checkRule({ ...options, table: table as string, index: options.index as string, match: (options as { match?: Record<string, unknown> }).match })
  const next = makeFunctionReference<'mutation', { now: number }>(fn)

  const define = internalMutation as unknown as (definition: {
    args: { now: ReturnType<typeof v.optional<ReturnType<typeof v.number>>> }
    returns: ReturnType<typeof v.object<{ deleted: ReturnType<typeof v.number>, more: ReturnType<typeof v.boolean> }>>
    handler: (ctx: GenericMutationCtx<DM>, args: RetentionArgs) => Promise<RetentionResult>
  }) => RegisteredMutation<'internal', RetentionArgs, Promise<RetentionResult>>

  const mutation = define({
    args: { now: v.optional(v.number()) },
    returns: v.object({ deleted: v.number(), more: v.boolean() }),
    handler: async (ctx, { now = Date.now() }) => {
      const cutoff = now - options.ttl
      const read = async (time: (range: IndexRangeLoose) => IndexRangeLoose, count: number) => (ctx.db.query(table) as unknown as ByIndex<DocumentByName<DM, T>>).withIndex(options.index as string, (q) => {
        let range = q
        for (const [field, value] of matched) range = range.eq(field, value)
        return time(range)
      }).take(count)
      // One row past the batch says whether another batch is wanted, so a pass that ends on a full batch does not run an empty one.
      const found = timeField === CREATION_TIME ? [] : await read(range => range.eq(timeField, undefined), batch + 1)
      // From the smallest number: Convex sorts `null` and every `bigint` below it, and neither is a time.
      if (found.length <= batch) found.push(...await read(range => range.gte(timeField, Number.NEGATIVE_INFINITY).lt(timeField, cutoff), batch + 1 - found.length))
      const rows = found.slice(0, batch)
      for (const row of rows) {
        try {
          await onDelete?.(ctx, row)
          await ctx.db.delete(table, row._id)
        }
        catch (error) {
          logBackend('error', 'retention.batch_failed', `The ${fn} pass could not delete the ${table} row ${String(row._id)}: its batch rolled back and the pass ends. The next pass retries.`, error)
          throw error
        }
      }
      const more = found.length > batch
      if (more) await ctx.scheduler.runAfter(0, next, { now })
      return { deleted: rows.length, more }
    },
  })
  if (options.schedule) schedules.set(mutation, { fn, schedule: options.schedule })
  return mutation
}

/**
 * Start every retention rule that has a `schedule` from your
 * `backend/crons.ts`: one cron each, named after the rule's `fn`. Pass the
 * rules' module (`import * as retention from './retention'`) or an object
 * of rules; anything else in it, and a rule with no `schedule`, is left out.
 * A rule it schedules needs no cron of yours: one under another name is a
 * second cron, and the rule runs twice.
 *
 * @guarantee Each rule runs on its own `schedule`, under its `fn` as the cron's name: renaming a rule renames its cron.
 *
 * @returns The `fn` of each rule it scheduled.
 *
 * @example
 * ```ts
 * // backend/crons.ts
 * import { cronJobs } from 'convex/server'
 * import { backend } from './backend'
 * import * as retention from './retention'
 *
 * const crons = cronJobs()
 * backend.retention.schedule(crons, retention)
 *
 * export default crons
 * ```
 */
export function scheduleRetention(crons: Crons, rules: Record<string, unknown>): string[] {
  const scheduled: string[] = []
  for (const rule of Object.values(rules)) {
    const found = rule !== null && (typeof rule === 'object' || typeof rule === 'function') ? schedules.get(rule) : undefined
    if (!found) continue
    const ref = makeFunctionReference<'mutation', RetentionArgs>(found.fn)
    if (found.schedule.cron !== undefined) crons.cron(found.fn, found.schedule.cron, ref, {})
    else crons.interval(found.fn, found.schedule.every, ref, {})
    scheduled.push(found.fn)
  }
  return scheduled
}

/** The rules that delete an app's old rows, `backend.retention`. */
export interface BackendRetention<DM extends GenericDataModel> {
  /** {@inheritDoc defineRetention} */
  define: <T extends TableNamesInDataModel<DM>, I extends IndexNames<NamedTableInfo<DM, T>>>(options: RetentionOptions<DM, T, I> & RetentionMatch<DM, T, I>) => RegisteredMutation<'internal', RetentionArgs, Promise<RetentionResult>>
  /** {@inheritDoc scheduleRetention} */
  schedule: (crons: Crons, rules: Record<string, unknown>) => string[]
}

/** `backend.retention`, over the app's internal mutation builder. */
export function createRetention<DM extends GenericDataModel>(internalMutation: MutationBuilder<DM, 'internal'>): BackendRetention<DM> {
  return { define: options => defineRetention(internalMutation, options), schedule: scheduleRetention }
}
