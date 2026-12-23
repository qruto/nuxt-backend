import type { GenericActionCtx, GenericMutationCtx, HttpRouter } from 'convex/server'
import { v } from 'convex/values'
import { describe, expectTypeOf, test } from 'vitest'
import type { Backend, BackendHooks, BackendOptions, User } from 'nuxt-backend/server'
import type { PackagedApi } from '../../src/convex/core/packaged-api'
import type { RegisteredDataModel } from '../../src/convex/core/register'
import { defineBackend } from 'nuxt-backend/server'
import { forwardEnv } from 'nuxt-backend/app'
import router from 'nuxt-backend/http'
import { api, internal } from '../fixtures/zero-scaffold/backend/_generated/api'
import type { DataModel, Doc, Id } from '../fixtures/zero-scaffold/backend/_generated/dataModel'
import authConfig from '../fixtures/zero-scaffold/backend/auth.config'
import { admin, backend, member, user } from '../fixtures/zero-scaffold/backend/backend'
import app from '../fixtures/zero-scaffold/backend/convex.config'
import '../fixtures/zero-scaffold/backend/notes'

// The zero-scaffold layout, as an app's TypeScript sees it: this file brings
// test/fixtures/zero-scaffold/backend into the program, so every file of
// that app type-checks here, its `backend.ts` included: a `defineBackend`
// call whose hooks read `backend` and `internal`, which the same call types.
// A cycle through that inference would fail here as TS7022 or TS7023.

describe('nuxt-backend/server', () => {
  test('Register carries the app\'s data model to every builder', () => {
    expectTypeOf<RegisteredDataModel>().toEqualTypeOf<DataModel>()
    user.query({
      args: {},
      returns: v.union(v.id('notes'), v.null()),
      handler: async (ctx) => {
        const first = await ctx.db.query('notes').first()
        expectTypeOf(first).toEqualTypeOf<Doc<'notes'> | null>()
        expectTypeOf(ctx.user.id).toBeString()
        // @ts-expect-error not a table of this app
        await ctx.db.query('nope').collect()
        // @ts-expect-error not a field of the index
        await ctx.db.query('notes').withIndex('by_author', q => q.eq('nope', 1)).collect()
        return (first?._id satisfies Id<'notes'> | undefined) ?? null
      },
    })
    member.mutation({ args: {}, returns: v.null(), handler: async ctx => void expectTypeOf(ctx.workspace.id).toBeString() })
    admin.query({ args: {}, returns: v.null(), handler: async ctx => void expectTypeOf(ctx.user.id).toBeString() })
  })

  test('a function of an app builder says what it answers', () => {
    // @ts-expect-error `returns` is required, as on the packaged builders
    user.query({ args: {}, handler: async () => 1 })
    // @ts-expect-error a bare handler declares no `returns`
    member.mutation(async () => null)
    // The answer is checked against it.
    // @ts-expect-error a string is no number
    admin.query({ args: {}, returns: v.number(), handler: async () => 'one' })
    expectTypeOf(user.query({ args: {}, returns: v.number(), handler: async () => 1 })).not.toBeNever()
  })

  test('a hook takes the event\'s ctx and may return anything', () => {
    expectTypeOf<Parameters<NonNullable<BackendHooks['user:created']>>>().toEqualTypeOf<[ctx: GenericMutationCtx<DataModel> | GenericActionCtx<DataModel>, user: Pick<User, 'id' | 'email' | 'name'>]>()
    expectTypeOf<Parameters<NonNullable<BackendHooks['user:deleted']>>>().toEqualTypeOf<[ctx: GenericMutationCtx<DataModel> | GenericActionCtx<DataModel>, user: Pick<User, 'id' | 'email' | 'name'>]>()
    expectTypeOf<ReturnType<NonNullable<BackendHooks['user:created']>>>().toBeUnknown()
    // Expression-bodied, block-bodied, sync and async all fit.
    const hooks = {
      'user:created': (ctx, created) => ctx.runMutation(internal.backend.forgetNotes, { userId: created.id }),
      'user:deleted': async (_ctx, deleted) => {
        expectTypeOf(deleted.id).toBeString()
      },
    } satisfies BackendHooks
    expectTypeOf(hooks['user:created']).returns.resolves.toBeNumber()
    // Each hook's event is typed by its name, and an email's data by its type.
    void ({
      'member:removed': (_ctx, { workspace, userId, role }) => expectTypeOf([workspace.id, userId, role]).toEqualTypeOf<string[]>(),
      'workspace:deleted': (_ctx, { workspace, userId }) => expectTypeOf([workspace.id, userId]).toEqualTypeOf<string[]>(),
      'event:recorded': (ctx, event) => ctx.runMutation(internal.backend.forgetNotes, { userId: event.id }),
      'job:ended': async (ctx, job) => {
        expectTypeOf(job.status).toEqualTypeOf<'done' | 'failed' | 'canceled'>()
        expectTypeOf(ctx).toEqualTypeOf<GenericMutationCtx<DataModel>>()
      },
      'credits:low': (_ctx, { balance, threshold }) => expectTypeOf([balance, threshold]).toEqualTypeOf<Array<number | undefined>>(),
      'email:event': (_ctx, event) => {
        if (event.type === 'email.bounced') expectTypeOf(event.data.bounce).toEqualTypeOf<{ type?: string, subType?: string, message?: string } | undefined>()
      },
    } satisfies BackendHooks)
    // @ts-expect-error no such hook
    void ({ 'user:renamed': () => {} } satisfies BackendHooks)
  })

  test('infers nothing from its options, so a flag key and a limit name are strings', () => {
    // A signature that inferred the keys would close a cycle through any hook
    // that returns what it reads from `backend` or `internal` (TS7022): the
    // fixture's `user:created` is one. The keys are checked at runtime.
    expectTypeOf(backend).toEqualTypeOf<Backend>()
    expectTypeOf<Parameters<typeof backend.flags.requireFlag>[1]>().toBeString()
    user.mutation({
      args: {},
      returns: v.null(),
      handler: async (ctx) => {
        await backend.flags.isEnabled(ctx, 'betaNotes')
        await backend.limits.limit(ctx, 'noteWrite', { key: ctx.user.id })
        // A limit the package ships.
        await backend.limits.limit(ctx, 'write', { key: ctx.user.id })
      },
    })
  })

  test('every domain is on the instance, the optional ones included', () => {
    expectTypeOf(backend.billing.api.getPricing).toEqualTypeOf<PackagedApi['getPricing']>()
    expectTypeOf(backend.ai.api).toHaveProperty('getAdminCosts')
    expectTypeOf(backend.referrals.api).toHaveProperty('runReferralSweep')
    expectTypeOf(backend.access.waitlist.api).toHaveProperty('joinWaitlist')
    expectTypeOf(backend.email.defineSequence).toBeFunction()
    expectTypeOf(backend.auth).toHaveProperty('createAuth')
  })

  test('takes no option a domain is handed by the package', () => {
    expectTypeOf<BackendOptions>().not.toHaveProperty('components')
    // What one domain hands another, under no key: an option `defineBackend` overwrites would do nothing.
    type Handed = 'components' | 'audit' | 'email' | 'paths' | 'rateLimiter' | 'hooks' | 'onEvent' | 'access' | 'account'
    // `labels` holds the copy by group and `routes` the webhook paths: a key of theirs bears a domain's name.
    type Domain = Exclude<keyof BackendOptions, 'labels' | 'routes'>
    expectTypeOf<{ [Key in Domain]-?: Extract<keyof NonNullable<BackendOptions[Key]>, Handed> }[Domain]>().toBeNever()
    // The administrators are named once, under `admin`.
    expectTypeOf<{ [Key in Exclude<keyof BackendOptions, 'admin'>]-?: Extract<keyof NonNullable<BackendOptions[Key]>, 'adminRoles' | 'adminUserIds'> }[Exclude<keyof BackendOptions, 'admin'>]>().toBeNever()
    expectTypeOf<NonNullable<BackendOptions['billing']>>().not.toHaveProperty('email')
    // Content duties take the app's own code and nothing the call already holds.
    expectTypeOf<NonNullable<BackendOptions['admin']>>().toHaveProperty('reports')
    expectTypeOf<NonNullable<BackendOptions['admin']>>().not.toHaveProperty('email')
    expectTypeOf<NonNullable<BackendOptions['admin']>>().not.toHaveProperty('paths')
    expectTypeOf<NonNullable<BackendOptions['auth']>>().not.toHaveProperty('onUserCreated')
    expectTypeOf<NonNullable<BackendOptions['events']>>().not.toHaveProperty('onEvent')
    expectTypeOf<NonNullable<BackendOptions['email']>>().not.toHaveProperty('onEvent')
    expectTypeOf<NonNullable<BackendOptions['ai']>>().not.toHaveProperty('hooks')
    expectTypeOf<NonNullable<BackendOptions['ai']>>().not.toHaveProperty('billing')
    expectTypeOf(defineBackend).toBeCallableWith()
  })
})

describe('nuxt-backend/api', () => {
  test('the star puts every packaged function under the one namespace', () => {
    expectTypeOf(api.backend.getAuthUser._visibility).toEqualTypeOf<'public'>()
    expectTypeOf(internal.backend.resyncEntitlements._visibility).toEqualTypeOf<'internal'>()
    expectTypeOf(api.backend.getPricing._args).toEqualTypeOf<{ currency?: string, discount?: string }>()
    expectTypeOf(api.backend.getAccessPhase._returnType).toHaveProperty('phase')
    // @ts-expect-error an internal function is not in the public api
    void api.backend.resyncEntitlements
    // @ts-expect-error a public function is not in internal
    void internal.backend.getAuthUser
  })

  test('the app\'s own exports sit beside them', () => {
    expectTypeOf(internal.backend.onSignup._visibility).toEqualTypeOf<'internal'>()
    expectTypeOf(internal.backend.forgetNotes._args).toEqualTypeOf<{ userId: string }>()
    expectTypeOf(api.notes.addNote._returnType).toEqualTypeOf<Id<'notes'>>()
  })
})

describe('the managed files', () => {
  test('http, auth.config and convex.config type-check as written', () => {
    expectTypeOf(router).toEqualTypeOf<HttpRouter>()
    expectTypeOf(authConfig.providers).toBeArray()
    expectTypeOf(forwardEnv(app.env)).toHaveProperty('EMAIL_API_KEY')
    expectTypeOf(forwardEnv(app.env)).not.toHaveProperty('AUTH_SECRET')
  })
})
