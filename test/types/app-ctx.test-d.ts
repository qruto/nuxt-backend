import type { FunctionReference, GenericActionCtx, GenericDataModel, GenericMutationCtx, GenericQueryCtx } from 'convex/server'
import { describe, expectTypeOf, test } from 'vitest'
import type { Backend } from 'nuxt-backend/server'
import type { JobQueue, Knowledge } from 'nuxt-backend/ai'
import type { WorkspaceOptions } from 'nuxt-backend/auth'
import type { JobRecord } from '../../src/convex/ai/jobs/queue'
import type { DataModel } from '../fixtures/zero-scaffold/backend/_generated/dataModel'

// An app passes its own ctx to the package's helpers, and its ctx is typed by
// its own schema: `GenericActionCtx<DataModel>`, not the generic model a
// package function sees. A helper that asks for the generic one refuses it,
// since the app's `db` and `vectorSearch` know only the app's tables. The
// model here is the zero-scaffold app's, with a table of its own.

type QueryCtx = GenericQueryCtx<DataModel>
type MutationCtx = GenericMutationCtx<DataModel>
type ActionCtx = GenericActionCtx<DataModel>

/** Whether a parameter that takes the generic ctx of a kind refuses the app's of the same kind. */
type Refuses<Ctx, Generic, Own> = [Generic] extends [Ctx] ? [Own] extends [Ctx] ? false : true : false

/** The helpers of `Domain` that refuse the app's ctx where they take the generic one. A member under a symbol is the package's own. */
type Refusing<Domain> = {
  [Key in keyof Domain & string]-?: NonNullable<Domain[Key]> extends (ctx: infer Ctx, ...rest: never[]) => unknown
    ? true extends Refuses<Ctx, GenericQueryCtx<GenericDataModel>, QueryCtx> | Refuses<Ctx, GenericMutationCtx<GenericDataModel>, MutationCtx> | Refuses<Ctx, GenericActionCtx<GenericDataModel>, ActionCtx>
      ? Key
      : never
    : never
}[keyof Domain & string]

describe('a helper that takes a ctx', () => {
  test('takes the app\'s own, in every domain', () => {
    expectTypeOf<Refusing<Backend['access']>>().toBeNever()
    expectTypeOf<Refusing<Backend['access']['gate']>>().toBeNever()
    expectTypeOf<Refusing<Backend['access']['waitlist']>>().toBeNever()
    expectTypeOf<Refusing<Backend['account']>>().toBeNever()
    expectTypeOf<Refusing<Backend['admin']>>().toBeNever()
    expectTypeOf<Refusing<Backend['ai']>>().toBeNever()
    expectTypeOf<Refusing<Backend['billing']>>().toBeNever()
    expectTypeOf<Refusing<Backend['email']>>().toBeNever()
    expectTypeOf<Refusing<Backend['email']['preferences']>>().toBeNever()
    expectTypeOf<Refusing<Backend['events']>>().toBeNever()
    expectTypeOf<Refusing<Backend['flags']>>().toBeNever()
    expectTypeOf<Refusing<Backend['limits']>>().toBeNever()
    expectTypeOf<Refusing<Backend['notifications']>>().toBeNever()
    expectTypeOf<Refusing<Backend['referrals']>>().toBeNever()
    expectTypeOf<Refusing<Backend['storage']>>().toBeNever()
    expectTypeOf<Refusing<Backend['workflows']>>().toBeNever()
    expectTypeOf<Refusing<Backend['workspaces']>>().toBeNever()
  })

  test('the reads a rule for new workspaces needs take the ctx it is asked with, a mutation\'s or an action\'s', () => {
    type RuleCtx = Parameters<NonNullable<WorkspaceOptions<DataModel>['canCreate']>>[0]
    expectTypeOf<RuleCtx>().toExtend<Parameters<Backend['workspaces']['list']>[0]>()
    expectTypeOf<RuleCtx>().toExtend<Parameters<Backend['billing']['activePlans']>[0]>()
  })

  test('knowledge.addDocument takes an action\'s', () => {
    expectTypeOf<Refusing<Knowledge>>().toBeNever()
    expectTypeOf<ActionCtx>().toExtend<Parameters<Knowledge['addDocument']>[0]>()
    const seed = (ctx: ActionCtx, knowledge: Knowledge) => knowledge.addDocument(ctx, { namespace: 'app', title: 'Guide', text: 'How it works.' })
    expectTypeOf(seed).returns.resolves.toEqualTypeOf<{ documentId: string }>()
  })

  test('a job queue takes a mutation\'s, and reads with a query\'s', () => {
    expectTypeOf<Refusing<JobQueue>>().toBeNever()
    const draw = async (ctx: MutationCtx, jobs: JobQueue, kind: FunctionReference<'mutation', 'internal'>) => {
      const { jobId } = await jobs.enqueue(ctx, kind, {})
      return await jobs.cancel(ctx, jobId)
    }
    expectTypeOf(draw).returns.resolves.toEqualTypeOf<'queued' | 'running' | null>()
    const read = (ctx: QueryCtx, jobs: JobQueue) => jobs.get(ctx, 'job')
    expectTypeOf(read).returns.resolves.toEqualTypeOf<JobRecord | null>()
    expectTypeOf<MutationCtx>().toExtend<Parameters<JobQueue['get']>[0]>()
  })
})
