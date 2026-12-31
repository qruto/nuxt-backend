import type { ComputedRef } from 'vue'
import { type AuthConfig, cronJobs, type DataModelFromSchemaDefinition, defineSchema, defineTable, type FunctionReference, type FunctionReturnType, type HttpRouter, internalMutationGeneric, type MutationBuilder, type RegisteredMutation, type RegisteredQuery } from 'convex/server'
import { customCtx, customMutation } from 'convex-helpers/server/customFunctions'
import { type GenericId, v } from 'convex/values'
import type { WorkflowManager } from '@convex-dev/workflow'
import { describe, expectTypeOf, test } from 'vitest'
import type { Plugin } from 'vitest/config'
import type pkg from '../../package.json'
import backendModule, { type ModuleOptions } from 'nuxt-backend'
import { setupAuth, type SetupAuthOptions } from '#hub/auth'
import packagedRouter from 'nuxt-backend/http'
import { registerBackendRoutes } from '#hub/routes'
import { type Backend, defineBackend } from 'nuxt-backend/server'
import type { PackagedApi } from '../../src/convex/core/packaged-api'
import { type Account, type AccountErasurePlan, setupAccount } from '#hub/account'
import type { Admin } from '#hub/admin'
import type { Audit } from '#hub/audit'
import type { Notifications } from '#hub/notifications'
import type { Storage } from '#hub/storage'
import type * as packagedApi from 'nuxt-backend/api'
import { createRetention } from '../../src/convex/core/retention'
import { createFunctions, normalizeEmail, randomToken, type RetentionResult, sha256Hex } from '#hub/functions'
import { DEFAULT_LIMITS, MINUTE, checkIn, reportError, withReporting } from 'nuxt-backend/server'
import { SENSITIVE_ACTIONS } from 'nuxt-backend/auth'
import { env, forwardEnv, type Stage, stage } from 'nuxt-backend/app'
import { type BillingEntity, defineCatalog } from 'nuxt-backend/billing'
import type { BillingAccessRule, BillingEntityCtx, SetupBillingConfig } from '../../src/convex/billing/types/setup'
import { setupBilling } from '#hub/billing'
import type { AppLabels, EmailData, NotificationEmail, NotificationPage, UnreadCount } from 'nuxt-backend/email'
import type { EmailWebhookEventType, EMAIL_EVENTS } from '#hub/email'
import type { NotifyOptions } from '../../src/convex/email/notifications/rules'
import { setupEmail } from '#hub/email'
import { setupPresence } from '#hub/presence'
import { setupRateLimiter } from '#hub/rate-limit'
import { search } from 'nuxt-backend/data'
import { defineEmailSequence, setupWorkflows } from '#hub/workflows'
import { type AuditPage, vBackendEvent } from 'nuxt-backend/events'
import { setupAudit } from '#hub/audit'
import type { AccessPhase, AdminFlag, FlagValues } from 'nuxt-backend/access'
import type { Access } from '#hub/access'
import type { Waitlist } from '../../src/convex/access/waitlist'
import { setupAccess, setupWaitlist } from '#hub/access'
import type { AccountDeletion, AccountExport, AccountExportStatus, AdminUserDetail, AdminUserPage, AdminWorkspaceDetail, AdminWorkspacePage } from 'nuxt-backend/auth'
import { setupAdmin } from '#hub/admin'
import type { Flags } from '#hub/flags'
import { setupFlags } from '#hub/flags'
import { checkFlags } from '../../src/convex/flags/rules'
import { setupStorage } from '#hub/storage'
import type { StoredFile } from 'nuxt-backend/data'
import { setupNotifications } from '#hub/notifications'
import { type AiRateLimiter, setupAi } from '#hub/ai'
import { priceTokens, type MeteredContext, type ModelStatus, type StepResult } from 'nuxt-backend/ai'
import type { ImageStoreContext } from '../../src/convex/ai/provenance'
import type { ReportedCost } from '../../src/convex/ai/config'
import backendComponent from 'nuxt-backend/convex.config'
import authConfig, { defineAuthConfig } from 'nuxt-backend/auth.config'
import componentKit, { asUser, type BackendTest, backendTest, drain, fixtures, seedBilling, seedCredits, seedWorkspace, stubStorage, type TestUser } from 'nuxt-backend/test'
import { backendEslint } from 'nuxt-backend/eslint'
import { backendVitest, type MockBackend, mockBackend } from 'nuxt-backend/test-utils'
import type { BackendMockUser } from '../../src/runtime/test-utils/mock'
import type { Linter } from 'eslint'
import { useCredits } from '../../src/runtime/billing/composables/use-credits'
// The ComponentApi's subpath is Convex codegen output (see `Untyped`): read
// here for its type only, from the committed source like every subpath.
import type { ComponentApi } from 'nuxt-backend/_generated/component'

// The typed subpaths are the product. The runtime tests import the same
// sources by the same names (test/aliases.ts) to run them; only this file
// asserts what a consumer's `nuxt-backend/<subpath>` gives back. These assertions are the compile: vitest
// hands this file to tsc (the `types` project) and maps each type error to the
// `test` it sits in, so a failure names the subpath. A few load-bearing shapes
// per entry, not the whole surface — the export names are frozen in
// test/nuxt/public-surface.test.ts; this file pins the types behind the names
// a scaffolded app calls first.

/** `exports` keys that carry no TypeScript: self-reference, the Convex codegen output and its `.js` twins. */
type Untyped
  = | './package.json'
    | './_generated/component'
    | './_generated/component.js'
    | './convex.config.js'

type Tested
  = | '.'
    | './auth'
    | './server'
    | './api'
    | './http'
    | './app'
    | './billing'
    | './email'
    | './data'
    | './events'
    | './access'
    | './ai'
    | './convex.config'
    | './auth.config'
    | './test'
    | './test-utils'
    | './eslint'

type Subpath = Exclude<keyof typeof pkg.exports, Untyped>

test('every typed subpath in package.json exports is covered here', () => {
  // `exports` is read as a literal type, so a subpath added to package.json
  // without a line here — or a line here that no longer resolves — fails the
  // compile, not a reviewer's memory.
  expectTypeOf<Exclude<Subpath, Tested>>().toEqualTypeOf<never>()
  expectTypeOf<Exclude<Tested, Subpath>>().toEqualTypeOf<never>()
})

test('nuxt-backend', () => {
  expectTypeOf(backendModule).toBeFunction()
  // Pages take paths only: every page mounts, a string moves it.
  expectTypeOf<{ pricing: '/plans' }>().toExtend<NonNullable<ModuleOptions['pages']>>()
  expectTypeOf<false>().not.toExtend<ModuleOptions['pages']>()
  // The end-user MCP endpoint waits for the next release: no `mcp` option.
  expectTypeOf<ModuleOptions>().not.toHaveProperty('mcp')
})

// The Convex integrations — what a scaffolded `backend/*.ts` calls.
describe('integrations', () => {
  test('nuxt-backend/auth', () => {
    // The setup returns the pieces the scaffold re-exports.
    expectTypeOf(setupAuth).returns.toHaveProperty('getAuthUser')
    expectTypeOf(setupAuth).returns.toHaveProperty('createAuth')
    expectTypeOf(setupAuth).returns.toHaveProperty('authComponent')
    // The templates live with the email instance, which every auth email goes through.
    expectTypeOf(setupAuth).returns.not.toHaveProperty('emailTemplates')
    expectTypeOf(setupAuth).returns.not.toHaveProperty('createAuthOptions')
    // The cross-component wiring sits at the top level of the options.
    expectTypeOf<SetupAuthOptions>().toHaveProperty('rateLimiter')
    expectTypeOf<SetupAuthOptions['email']>().not.toBeNullable()
    expectTypeOf<SetupAuthOptions>().not.toHaveProperty('integrations')
  })

  test('nuxt-backend/server', () => {
    // One call, no type argument and no components; every option is optional.
    expectTypeOf(defineBackend).toBeCallableWith()
    expectTypeOf(defineBackend).returns.toEqualTypeOf<Backend>()
    expectTypeOf<Backend['functions']>().toHaveProperty('member')
  })

  test('nuxt-backend/api', () => {
    // Every packaged function is an export, and nothing else is.
    expectTypeOf<keyof typeof packagedApi>().toEqualTypeOf<keyof PackagedApi>()
    expectTypeOf<typeof packagedApi.getAuthUser>().toEqualTypeOf<PackagedApi['getAuthUser']>()
  })

  test('nuxt-backend/http', () => {
    // The router of an app defineBackend wires, as the managed http.ts exports it.
    expectTypeOf(packagedRouter).toEqualTypeOf<HttpRouter>()
    // Mounts onto the app's router and returns nothing.
    expectTypeOf(registerBackendRoutes).parameter(0).toEqualTypeOf<HttpRouter>()
    expectTypeOf(registerBackendRoutes).returns.toBeVoid()
    // Every part is required: a route left out would answer 404 at its first call.
    expectTypeOf<Parameters<typeof registerBackendRoutes>[1]['billing']>().not.toBeNullable()
    expectTypeOf<Parameters<typeof registerBackendRoutes>[1]['email']>().not.toBeNullable()
    expectTypeOf<Parameters<typeof registerBackendRoutes>[1]['ai']>().not.toBeNullable()
    expectTypeOf<Parameters<typeof registerBackendRoutes>[1]['auth']>().not.toHaveProperty('mcp')
  })

  test('functions, internal since 0.7', () => {
    // Every tier a scaffolded `functions.ts` exports, from one call, and the
    // internal mutation that makes the first administrator.
    for (const tier of ['authed', 'workspace', 'admin', 'setUserRole'] as const) expectTypeOf(createFunctions).returns.toHaveProperty(tier)
    expectTypeOf(createFunctions).parameter(1).toHaveProperty('components')
    expectTypeOf(SENSITIVE_ACTIONS).toBeObject()
  })

  test('nuxt-backend/app', () => {
    // The env declaration `defineApp` receives — required vs optional is typed.
    expectTypeOf(env.AUTH_SECRET.isOptional).toEqualTypeOf<'required'>()
    expectTypeOf(env.EMAIL_API_KEY.isOptional).toEqualTypeOf<'optional'>()
    // The kind of deployment, for an app's own code.
    expectTypeOf(stage()).toEqualTypeOf<Stage | undefined>()
    expectTypeOf<Stage>().toEqualTypeOf<'development' | 'preview' | 'sandbox' | 'production'>()
    expectTypeOf(forwardEnv(env)).toHaveProperty('MONITORING_DSN')
    expectTypeOf(forwardEnv({ ...env, MINE: 1 })).not.toHaveProperty('MINE')
  })

  test('nuxt-backend/billing', () => {
    expectTypeOf(setupBilling).parameter(1).toEqualTypeOf<SetupBillingConfig>()
    expectTypeOf<SetupBillingConfig['email']>().not.toBeNullable()
    expectTypeOf(setupBilling).returns.toHaveProperty('api')
    // The provider's own client never leaves setupBilling.
    expectTypeOf<Extract<keyof ReturnType<typeof setupBilling>, 'provider'>>().toBeNever()
    // One entity resolver, and none of the provider client's own option names.
    // A checking call hands the resolver its rule; resolving alone passes none.
    expectTypeOf<SetupBillingConfig['resolveEntity']>().toEqualTypeOf<((ctx: BillingEntityCtx, rule?: BillingAccessRule) => Promise<BillingEntity | null>) | undefined>()
    expectTypeOf<Extract<keyof SetupBillingConfig, 'getUserInfo' | 'currentUserId' | 'organizationToken' | 'server'>>().toBeNever()
    expectTypeOf(defineCatalog).toBeFunction()
  })

  test('nuxt-backend/email', () => {
    expectTypeOf(setupEmail).returns.toHaveProperty('send')
    // The templates of every email the package sends, rendered or sent by name.
    expectTypeOf(setupEmail).returns.toHaveProperty('render')
    expectTypeOf(setupEmail).returns.toHaveProperty('sendTemplate')
    expectTypeOf(setupEmail).returns.toHaveProperty('api')
    expectTypeOf<EmailWebhookEventType>().toExtend<(typeof EMAIL_EVENTS)[number]>()
  })

  test('presence, internal since 0.7', () => {
    // The three functions nuxt-backend/api exports, and the component's own client.
    expectTypeOf<keyof ReturnType<typeof setupPresence>['api']>().toEqualTypeOf<'listRoomMembers' | 'sendHeartbeat' | 'leaveRoom'>()
    expectTypeOf(setupPresence).returns.toHaveProperty('removeRoomUser')
  })

  test('rate-limit, internal since 0.7', () => {
    // The defaults keep their literal kinds, so `limit(ctx, 'emailOtp')` knows
    // it is a bucket; custom limits widen the set, not the defaults.
    expectTypeOf(DEFAULT_LIMITS.emailOtp.kind).toEqualTypeOf<'token bucket'>()
    expectTypeOf(DEFAULT_LIMITS.emailOtpGlobal.kind).toEqualTypeOf<'fixed window'>()
    expectTypeOf(setupRateLimiter).returns.toHaveProperty('limit')
    // What setupAi's budget gives back through, with the limiter's own signature.
    expectTypeOf<ReturnType<typeof setupRateLimiter>>().toExtend<AiRateLimiter>()
    expectTypeOf(MINUTE).toBeNumber()
  })

  test('nuxt-backend/data', () => {
    expectTypeOf<Backend['search']['define']>().toBeFunction()
    expectTypeOf(search).toBeFunction()
  })

  test('workflows, internal since 0.7', () => {
    expectTypeOf(setupWorkflows).returns.toEqualTypeOf<WorkflowManager>()
    expectTypeOf(defineEmailSequence).toBeFunction()
  })

  test('nuxt-backend/events', () => {
    const components = null as unknown as Parameters<typeof setupAudit>[0]
    const audit = setupAudit(components)
    expectTypeOf(audit).toExtend<Audit>()
    const ctx = null as unknown as Parameters<Audit['recordBackendEvent']>[0]
    // A package kind takes its own fields, typed.
    void audit.recordBackendEvent(ctx, { type: 'workspace.member_invited', entityId: 'w1', data: { role: 'member' } })
    // @ts-expect-error -- a role is a string
    void audit.recordBackendEvent(ctx, { type: 'workspace.member_invited', entityId: 'w1', data: { role: 1 } })
    // @ts-expect-error -- not a field of the kind
    void audit.recordBackendEvent(ctx, { type: 'auth.signed_in', data: { email: 'a@b.c' } })
    // An app's own kind lives under `app.`, with flat values.
    void audit.recordBackendEvent(ctx, { type: 'app.project_archived', targetId: 'p1', data: { name: 'Apollo', count: 2 } })
    // @ts-expect-error -- not a kind, and not under `app.`
    void audit.recordBackendEvent(ctx, { type: 'project.archived' })
    // A person's read answers a page, or `null` to a caller it is not for; the administrator's refuses anyone else.
    type Answers<Q> = Q extends RegisteredQuery<'public', infer _Args, infer Result> ? Awaited<Result> : never
    expectTypeOf<Answers<typeof audit.api.listActivity>>().toEqualTypeOf<AuditPage | null>()
    expectTypeOf<Answers<typeof audit.api.listAdminActivity>>().toEqualTypeOf<AuditPage>()
    expectTypeOf(vBackendEvent.type.id).toEqualTypeOf<string>()
  })

  test('nuxt-backend/access', () => {
    const components = null as unknown as Parameters<typeof setupAccess>[0]
    const audit = null as unknown as Parameters<typeof setupAccess>[1]['audit']
    const access = setupAccess(components, { phases: ['invite-only', 'public'], domains: ['panels.example'], audit })
    expectTypeOf(access).toEqualTypeOf<Access>()
    expectTypeOf(access.phases).toEqualTypeOf<readonly AccessPhase[]>()
    // @ts-expect-error -- a phase is one of the three
    setupAccess(components, { phases: ['beta'], audit })
    // setupAuth takes the instance as `access`.
    expectTypeOf(access).toMatchTypeOf<NonNullable<Parameters<typeof setupAuth>[2]['access']>>()
  })

  test('nuxt-backend/access, the waitlist', () => {
    const components = null as unknown as Parameters<typeof setupWaitlist>[0]
    const options = null as unknown as Parameters<typeof setupWaitlist>[1]
    const waitlist = setupWaitlist(components, { ...options, questions: { role: ['Writer', 'Illustrator'] } })
    expectTypeOf(waitlist).toEqualTypeOf<Waitlist>()
    expectTypeOf(waitlist.questions).toEqualTypeOf<Readonly<Record<string, readonly string[]>>>()
    expectTypeOf(waitlist.api).toHaveProperty('joinWaitlist')
    expectTypeOf(waitlist.api).toHaveProperty('admitWaitlist')
    // @ts-expect-error -- the access instance and the email instance are required
    setupWaitlist(components, { questions: {} })
  })

  test('account, internal since 0.7', () => {
    const components = null as unknown as Parameters<typeof setupAccount>[0]
    const account = setupAccount(components)
    expectTypeOf(account).toEqualTypeOf<Account>()
    // An app's own source names its export query and its erasure mutation.
    const exportFor = null as unknown as FunctionReference<'query', 'internal', { userId: string }, unknown>
    const forgetFor = null as unknown as FunctionReference<'mutation', 'internal', { userId?: string, email?: string }, { done: boolean } | null>
    setupAccount(components, { sources: { todos: { description: 'To-dos', export: exportFor, forget: forgetFor } } })
    // @ts-expect-error -- a source says what it holds
    setupAccount(components, { sources: { todos: { export: exportFor } } })
    // The export answers its link; the status, `null` to a caller it is not for.
    type Answers<Q> = Q extends RegisteredQuery<'public', infer _Args, infer Result> ? Awaited<Result> : never
    expectTypeOf<Answers<typeof account.api.getAccountExport>>().toEqualTypeOf<AccountExportStatus | null>()
    expectTypeOf(account.forget).returns.resolves.toEqualTypeOf<AccountErasurePlan>()
    expectTypeOf<AccountExport['url']>().toEqualTypeOf<string>()
    expectTypeOf<AccountExport['parts'][number]['files']>().toEqualTypeOf<number>()
    // A deletion waits out its grace period: the caller's own date, or nothing; the link's token cancels it.
    expectTypeOf<Answers<typeof account.api.getAccountDeletion>>().toEqualTypeOf<AccountDeletion | null>()
    type Takes<M> = M extends RegisteredMutation<'public', infer Args, infer _Result> ? Args : never
    expectTypeOf<Takes<typeof account.api.cancelAccountDeletion>>().toEqualTypeOf<{ token?: string }>()
    expectTypeOf(account.scheduleDeletion).returns.resolves.toEqualTypeOf<AccountDeletion>()
    setupAccount(components, { grace: 7 * 24 * 60 * 60 * 1000, paths: { keepAccount: '/keep' } })
    // @ts-expect-error -- the keep page's path comes from nuxt.config, through the generated paths
    setupAccount(components, { keepPath: '/keep' })
    // @ts-expect-error -- the grace period is a number of milliseconds
    setupAccount(components, { grace: '7 days' })
  })

  test('notifications, internal since 0.7', () => {
    const components = null as unknown as Parameters<typeof setupNotifications>[0]
    const notifications = setupNotifications(components, { notify: { 'app.strip_ready': { channels: ['app'], link: event => `/strips/${event.targetId}` } } })
    expectTypeOf(notifications).toEqualTypeOf<Notifications>()
    // The reads answer a page and a count; the write names what it marks.
    type Answers<Q> = Q extends RegisteredQuery<'public', infer _Args, infer Result> ? Awaited<Result> : never
    expectTypeOf<Answers<typeof notifications.api.listNotifications>>().toEqualTypeOf<NotificationPage>()
    expectTypeOf<Answers<typeof notifications.api.getUnreadCount>>().toEqualTypeOf<UnreadCount>()
    expectTypeOf<NotifyOptions>().toMatchTypeOf<Record<`app.${string}`, unknown>>()
    // A kind's own email: the message without its address, or none; what the package makes by default is one too.
    const stripReady: NotificationEmail = async (notification, { ctx, byDefault }) => {
      expectTypeOf(notification).toEqualTypeOf<EmailData<'notification'>>()
      expectTypeOf(ctx.runQuery).toBeFunction()
      return notification.event.targetId ? { ...await byDefault(notification), subject: notification.words.title } : null
    }
    setupNotifications(components, { notify: { 'app.strip_ready': { channels: ['email'], email: stripReady }, 'app.strip_shared': { channels: ['email'], email: ({ words }) => ({ subject: words.title, blocks: [{ quote: { text: 'Hi' } }] }) } } })
    // @ts-expect-error -- a picture says what it shows
    setupNotifications(components, { notify: { 'app.strip_ready': { channels: ['email'], email: () => ({ subject: 'Ready', blocks: [{ image: { src: 'https://example.com/a.png' } }] }) } } })
    // @ts-expect-error -- a notify key is one of the app's own, under app.
    setupNotifications(components, { notify: { strip_ready: { channels: ['app'] } } })
    // @ts-expect-error -- the channels are app, email and push
    setupNotifications(components, { notify: { 'app.strip_ready': { channels: ['sms'] } } })
  })

  test('the labels an app sets word its own events on the activity trail', () => {
    expectTypeOf<{ audit: { events: { app: { strip_ready: string, strip: { removed: string } } } } }>().toMatchTypeOf<AppLabels>()
    // @ts-expect-error -- an event outside `app` is the package's own, by its name
    expectTypeOf<{ audit: { events: { auth: { signed_inn: string } } } }>().toMatchTypeOf<AppLabels>()
  })

  test('admin, internal since 0.7', () => {
    const components = null as unknown as Parameters<typeof setupAdmin>[0]
    const admin = setupAdmin(components, { adminRoles: ['admin', 'support'] })
    expectTypeOf(admin).toEqualTypeOf<Admin>()
    // @ts-expect-error -- the roles are a list
    setupAdmin(components, { adminRoles: 'admin' })
    // A list answers its rows, and refuses anyone who is no administrator; one row is `null` when it does not exist.
    type Answers<Q> = Q extends RegisteredQuery<'public', infer _Args, infer Result> ? Awaited<Result> : never
    expectTypeOf<Answers<typeof admin.api.listAdminUsers>>().toEqualTypeOf<AdminUserPage>()
    expectTypeOf<Answers<typeof admin.api.getAdminUser>>().toEqualTypeOf<AdminUserDetail | null>()
    expectTypeOf<Answers<typeof admin.api.listAdminWorkspaces>>().toEqualTypeOf<AdminWorkspacePage>()
    expectTypeOf<Answers<typeof admin.api.getAdminWorkspace>>().toEqualTypeOf<AdminWorkspaceDetail | null>()
    expectTypeOf<AdminUserDetail['sessions'][number]>().not.toHaveProperty('token')
    // With the app's DataModel, checking the reported row's table narrows its id to that table's.
    const _schema = defineSchema({ strips: defineTable({ idea: v.string(), authorId: v.string(), hidden: v.optional(v.boolean()) }) })
    type DM = DataModelFromSchemaDefinition<typeof _schema>
    const email = null as unknown as ReturnType<typeof setupEmail>
    setupAdmin<DM>(components, {
      email,
      reports: {
        describe: async (ctx, { table, id }) => {
          if (table !== 'strips') return null
          const strip = await ctx.db.get('strips', id)
          expectTypeOf(strip?.idea).toEqualTypeOf<string | undefined>()
          return strip && { title: strip.idea, authorId: strip.authorId }
        },
        hide: async (ctx, subject) => subject.table === 'strips' ? ctx.db.patch('strips', subject.id, { hidden: true }) : undefined,
      },
    })
  })

  test('nuxt-backend/server retention, and the token helpers kept internal', () => {
    const _schema = defineSchema({
      strips: defineTable({ status: v.string(), photoId: v.string(), updatedAt: v.number() }).index('by_status_and_updatedAt', ['status', 'updatedAt']),
      todos: defineTable({ done: v.boolean() }),
      keys: defineTable({ kind: v.string(), endsAt: v.optional(v.number()), never: v.union(v.number(), v.null()), big: v.int64(), text: v.string() })
        .index('by_endsAt', ['endsAt'])
        .index('by_kind_and_endsAt_and_text', ['kind', 'endsAt', 'text'])
        .index('by_never', ['never'])
        .index('by_big', ['big'])
        .index('by_text', ['text']),
    })
    type DM = DataModelFromSchemaDefinition<typeof _schema>
    const internalMutation = internalMutationGeneric as MutationBuilder<DM, 'internal'>
    const retention = createRetention(internalMutation)
    const rule = retention.define({
      fn: 'retention:pruneDrafts',
      table: 'strips',
      index: 'by_status_and_updatedAt',
      match: { status: 'draft' },
      ttl: 1000,
      // The row is typed from the schema, the context from the builder.
      onDelete: async (ctx, strip) => {
        expectTypeOf(strip.photoId).toBeString()
        await ctx.db.insert('todos', { done: false })
      },
    })
    expectTypeOf(rule).toEqualTypeOf<RegisteredMutation<'internal', { now?: number }, Promise<RetentionResult>>>()
    expectTypeOf<RetentionResult>().toEqualTypeOf<{ deleted: number, more: boolean }>()
    // A builder wrapped with custom context (the trigger-wrapped one an aggregate needs) is a builder all the same.
    const wrapped = customMutation(internalMutation, customCtx(() => ({})))
    createRetention<DM>(wrapped).define({ fn: 'retention:a', table: 'todos', index: 'by_creation_time', ttl: 0 })
    // @ts-expect-error -- not a table of this app
    retention.define({ fn: 'retention:b', table: 'comments', index: 'by_creation_time', ttl: 0 })
    // @ts-expect-error -- not an index of this table
    retention.define({ fn: 'retention:c', table: 'todos', index: 'by_status_and_updatedAt', ttl: 0 })
    // @ts-expect-error -- not a field of the index
    retention.define({ fn: 'retention:d', table: 'strips', index: 'by_status_and_updatedAt', match: { photoId: 'x' }, ttl: 0 })
    // @ts-expect-error -- the age is required
    retention.define({ fn: 'retention:e', table: 'todos', index: 'by_creation_time' })
    // The time is a number, or one that may be missing, after every matched field.
    retention.define({ fn: 'retention:h', table: 'keys', index: 'by_endsAt', ttl: 0 })
    retention.define({ fn: 'retention:i', table: 'keys', index: 'by_kind_and_endsAt_and_text', match: { kind: 'trial' }, ttl: 0 })
    // @ts-expect-error -- a string field is no time
    retention.define({ fn: 'retention:j', table: 'keys', index: 'by_text', ttl: 0 })
    // @ts-expect-error -- a nullable field is no time
    retention.define({ fn: 'retention:k', table: 'keys', index: 'by_never', ttl: 0 })
    // @ts-expect-error -- an int64 field is no time
    retention.define({ fn: 'retention:l', table: 'keys', index: 'by_big', ttl: 0 })
    // @ts-expect-error -- the field before the time is matched
    retention.define({ fn: 'retention:m', table: 'keys', index: 'by_kind_and_endsAt_and_text', ttl: 0 })
    // @ts-expect-error -- the field after both is a string
    retention.define({ fn: 'retention:n', table: 'keys', index: 'by_kind_and_endsAt_and_text', match: { kind: 'trial', endsAt: 1 }, ttl: 0 })
    // A rule's schedule is a cron expression or an interval; `schedule` starts the scheduled ones from crons.ts.
    const nightly = retention.define({ fn: 'retention:f', table: 'todos', index: 'by_creation_time', ttl: 0, schedule: { cron: '10 3 * * *' } })
    // @ts-expect-error -- a schedule is one of cron or every
    retention.define({ fn: 'retention:g', table: 'todos', index: 'by_creation_time', ttl: 0, schedule: { cron: '0 3 * * *', every: { hours: 1 } } })
    expectTypeOf(retention.schedule(cronJobs(), { nightly })).toEqualTypeOf<string[]>()
    expectTypeOf(randomToken()).toBeString()
    expectTypeOf(sha256Hex('x')).toEqualTypeOf<Promise<string>>()
    expectTypeOf(normalizeEmail('A@b.c')).toBeString()
  })

  test('storage, internal since 0.7', () => {
    const _schema = defineSchema({ strips: defineTable({ authorId: v.string(), coverId: v.optional(v.string()) }) })
    type DM = DataModelFromSchemaDefinition<typeof _schema>
    const components = null as unknown as Parameters<typeof setupStorage>[0]
    const storage = setupStorage<DM>(components, { maxSize: 1024, accept: ['image/png'], quota: { files: 10, bytes: 'storageBytes' } })
    expectTypeOf(storage).toEqualTypeOf<Storage<DM>>()
    const ctx = null as unknown as Parameters<typeof storage.store>[0]
    expectTypeOf(storage.store(ctx, new ArrayBuffer(1), { userId: 'u' })).toEqualTypeOf<Promise<StoredFile>>()
    storage.shareable('strips', { path: '/s', canShare: (caller, strip) => strip.authorId === caller.user.id, ogImage: strip => strip.coverId })
    // @ts-expect-error -- not a table of this app
    storage.shareable('todos', { path: '/t', canShare: () => true })
    // @ts-expect-error -- the owner names the account
    void storage.claim(ctx, 'kg2', { workspaceId: 'w' })
    // getFileUrl takes a storage id, as `<StorageImage :get-url>` does.
    type FileUrlArgs = typeof storage.api.getFileUrl extends RegisteredQuery<'public', infer Args, infer _R> ? Args : never
    expectTypeOf<FileUrlArgs['storageId']>().toEqualTypeOf<GenericId<'_storage'>>()
  })

  test('the flags of nuxt-backend/access', () => {
    const components = null as unknown as Parameters<typeof setupFlags>[0]
    const audit = null as unknown as Parameters<typeof setupFlags>[1]['audit']
    const definitions = checkFlags({ newEditor: { default: false, description: 'The rewritten editor.' } })
    const flags = setupFlags(components, { flags: definitions, audit })
    expectTypeOf(flags).toEqualTypeOf<Flags<typeof definitions>>()
    const ctx = null as unknown as Parameters<typeof flags.isEnabled>[0]
    // A flag the app declares, or one of the package's own.
    expectTypeOf(flags.isEnabled(ctx, 'newEditor')).toEqualTypeOf<Promise<boolean>>()
    expectTypeOf(flags.isEnabled(ctx, 'pause_checkout')).toEqualTypeOf<Promise<boolean>>()
    // @ts-expect-error -- not a flag of this app
    void flags.isEnabled(ctx, 'oldEditor')
    // @ts-expect-error -- a kill switch is honored by the package, never required by a function
    void flags.requireFlag(ctx, 'maintenance')
    // @ts-expect-error -- a default is true or false
    checkFlags({ newEditor: { default: 'yes', description: 'x' } })
    type Answers<Q> = Q extends RegisteredQuery<'public', infer _Args, infer Result> ? Awaited<Result> : never
    expectTypeOf<Answers<typeof flags.api.getFlags>>().toEqualTypeOf<FlagValues>()
    expectTypeOf<Answers<typeof flags.api.listAdminFlags>>().toEqualTypeOf<AdminFlag[]>()
  })

  test('nuxt-backend/ai', () => {
    expectTypeOf(setupAi).returns.toHaveProperty('meteredAction')
    expectTypeOf(setupAi).returns.toHaveProperty('modelStatus').returns.toEqualTypeOf<ModelStatus>()
    expectTypeOf(priceTokens).returns.toBeNumber()
    // ctx.model() hands an AI SDK model to generateText and the rest of the SDK.
    expectTypeOf<ReturnType<MeteredContext['model']>>().toHaveProperty('doGenerate')
    expectTypeOf<ReportedCost<Record<string, never>>>().toHaveProperty('creditsPerUsd').toBeNumber()
    // job.run hands back what the step returned, not the queue's own outcome.
    expectTypeOf<StepResult<{ value: string[] } | Record<string, unknown>>>().toEqualTypeOf<string[]>()
    // A generated image's id goes into a v.id('_storage') field as it is.
    expectTypeOf<Awaited<ReturnType<ImageStoreContext['storeImage']>>>().toEqualTypeOf<GenericId<'_storage'>>()
  })

  test('monitoring, internal since 0.7', () => {
    // A report never rejects: it resolves whether it was sent.
    expectTypeOf(reportError).returns.resolves.toBeBoolean()
    expectTypeOf(checkIn).parameter(1).toExtend<{ schedule?: { cron: string } | { every: { hours?: number } } } | undefined>()
    // A wrapped handler keeps the handler's own signature.
    const handler = withReporting(async (_ctx: { runQuery: unknown }, args: { url: string }) => args.url.length)
    expectTypeOf(handler).toEqualTypeOf<(ctx: { runQuery: unknown }, args: { url: string }) => Promise<number>>()
  })

  // The two files a scaffold re-exports verbatim.
  test('nuxt-backend/auth.config', () => {
    expectTypeOf(authConfig).toEqualTypeOf<AuthConfig>()
    expectTypeOf(defineAuthConfig).returns.toEqualTypeOf<AuthConfig>()
  })

  test('nuxt-backend/test', () => {
    expectTypeOf(componentKit.register).returns.toBeVoid()
    expectTypeOf(componentKit).toHaveProperty('schema')
    expectTypeOf(componentKit).toHaveProperty('modules')
    // A test app per call, and callers that carry a session's claims.
    expectTypeOf(backendTest).returns.toBeFunction()
    expectTypeOf(asUser).returns.resolves.toHaveProperty('userId')
    expectTypeOf(asUser).returns.resolves.toHaveProperty('query')
    expectTypeOf(seedWorkspace).returns.resolves.toBeString()
    // A person uploads, and gets the id their function claims; the helpers seed billing, drain the scheduler and answer storage URLs.
    expectTypeOf(backendTest).returns.returns.toExtend<BackendTest>()
    expectTypeOf(asUser).returns.resolves.toExtend<TestUser>()
    expectTypeOf<TestUser['upload']>().returns.resolves.toEqualTypeOf<string>()
    expectTypeOf(drain).returns.resolves.toBeVoid()
    expectTypeOf(seedBilling).returns.resolves.toBeVoid()
    expectTypeOf(seedCredits).returns.resolves.toBeVoid()
    expectTypeOf(stubStorage).returns.toEqualTypeOf<() => void>()
    // One object holds the test inputs: two markers that name what is found, one that does not, an image and a URL.
    expectTypeOf(fixtures.unsafe).toEqualTypeOf<(found: string) => string>()
    expectTypeOf(fixtures.borderline).toEqualTypeOf<(category: string) => string>()
    expectTypeOf(fixtures.knownAbuse).toExtend<string>()
    expectTypeOf(fixtures.png).toExtend<Parameters<TestUser['upload']>[0]>()
    expectTypeOf(fixtures.storageUrl).toExtend<string>()
  })
})

test('nuxt-backend/eslint', () => {
  // What `withNuxt(…)` and a plain flat config both take.
  expectTypeOf(backendEslint).returns.toEqualTypeOf<Linter.Config[]>()
  expectTypeOf(backendEslint).parameter(0).toExtend<{ functionsDir?: string, rules?: Linter.RulesRecord } | undefined>()
})

test('nuxt-backend/test-utils', () => {
  // What a Vitest project's `plugins` takes, and a mock whose state a test changes.
  expectTypeOf(backendVitest()).toExtend<Plugin>()
  const backend = mockBackend({ user: { name: 'Ada' }, queries: { 'billing:getCredits': null } })
  expectTypeOf(backend.state.user).toEqualTypeOf<BackendMockUser | null>()
  expectTypeOf(backend.signIn).returns.toEqualTypeOf<BackendMockUser>()
  expectTypeOf(backend.stub).returns.toEqualTypeOf<MockBackend>()
  expectTypeOf(backend.reset).returns.toBeVoid()
  // What `mount(…, { global: { provide } })` takes.
  expectTypeOf(backend.provides).returns.toExtend<Record<symbol, unknown>>()
  // A function by its name or its reference.
  expectTypeOf<string | FunctionReference<'action'>>().toExtend<Parameters<typeof backend.callsTo>[0]>()
})

// The component's definition and the API an app reaches it through, exactly as
// `app.use()` and `components.backend` see them.
describe('component', () => {
  test('nuxt-backend/convex.config', () => {
    expectTypeOf(backendComponent).toHaveProperty('use')
  })

  // What a consumer's `components.backend.*` is typed against. A public
  // component function without a return validator surfaces there as `any` —
  // these three once did.
  test('the ComponentApi types every query result', () => {
    type Api = ComponentApi
    expectTypeOf<FunctionReturnType<Api['email']['status']>>().not.toBeAny()
    expectTypeOf<FunctionReturnType<Api['email']['status']>>().toEqualTypeOf<NonNullable<FunctionReturnType<Api['email']['status']>> | null>()
    expectTypeOf<NonNullable<FunctionReturnType<Api['email']['get']>>>().toHaveProperty('finalizedAt').toEqualTypeOf<number>()
    expectTypeOf<NonNullable<FunctionReturnType<Api['email']['get']>>>().not.toHaveProperty('resendId')
    expectTypeOf<FunctionReturnType<Api['webhooks']['listRecent']>[number]['outcome']>().toEqualTypeOf<'ok' | 'invalid_signature' | 'unknown_type' | 'handler_error' | 'duplicate' | 'oversized' | 'missing_secret' | 'unreadable' | 'refused' | 'stale' | 'unverified'>()
  })
})

// The auto-imported composables have no subpath; `useCredits` stands in for
// them because its result is the shape a template binds to first.
test('useCredits (auto-imported)', () => {
  expectTypeOf(useCredits).returns.toHaveProperty('balance')
  expectTypeOf<ReturnType<typeof useCredits>['balance']>().toEqualTypeOf<ComputedRef<number | undefined>>()
})
