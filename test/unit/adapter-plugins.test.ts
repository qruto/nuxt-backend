import { describe, expect, it, vi } from 'vitest'
import { getAuthTables } from 'better-auth/db'
import type { BetterAuthOptions } from 'better-auth/minimal'
import { buildAuthOptions } from '../../src/convex/auth/better-auth-options'
import { authSchema } from '#hub/component-schema'
import '../../src/convex/components/backend/adapter'

// The component adapter names the auth library's unique fields itself
// (`options` in adapter.ts): the plugins that declare them would bring their
// routes into a module every signed-in request loads. The runtime instances
// are built by `buildAuthOptions`. This test holds the two together, by
// capturing the adapter's options getter at the `createApi` seam (the real
// implementation still runs).

const captured = vi.hoisted(() => ({
  adapterOptions: undefined as (() => BetterAuthOptions) | undefined,
}))

vi.mock('@convex-dev/better-auth', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@convex-dev/better-auth')>()
  const createApi: typeof actual.createApi = (schema, getOptions) => {
    captured.adapterOptions = getOptions as () => BetterAuthOptions
    return actual.createApi(schema, getOptions)
  }
  return { ...actual, createApi }
})

/** Table names (as stored) the Better Auth schema of these options needs. */
function tableNames(options: BetterAuthOptions): string[] {
  return [...new Set(Object.values(getAuthTables(options)).map(table => table.modelName))].sort()
}

function adapterOptions(): BetterAuthOptions {
  expect(captured.adapterOptions, 'adapter.ts must build its api through createApi').toBeTypeOf('function')
  return captured.adapterOptions!()
}

/** The fields no two rows of a table may share, as `table.field`: all the adapter reads of the schema beside its tables. */
function uniqueFields(options: BetterAuthOptions): string[] {
  return Object.values(getAuthTables(options)).flatMap((table) => {
    const single = (table.indexes ?? []).flatMap(index => index.unique && index.fields.length === 1 ? [index.fields[0]!] : [])
    const compound = (table.indexes ?? []).flatMap(index => index.unique && index.fields.length > 1 ? [index.fields.join('+')] : [])
    const marked = Object.entries(table.fields).flatMap(([key, field]) => field.unique ? [field.fieldName ?? key] : [])
    return [...new Set([...single, ...compound, ...marked])].map(field => `${table.modelName}.${field}`)
  }).sort()
}

/** The options of the instance `buildAuthOptions` builds, whose schema the adapter answers for. */
function runtimeOptions(config: Parameters<typeof buildAuthOptions>[1] = {}): BetterAuthOptions {
  return buildAuthOptions({} as never, config) as BetterAuthOptions
}

describe('adapter schema ⇄ runtime plugins', () => {
  // The runtime default turns Better Auth's own limiter off; the adapter
  // answers for its table too, for an app that opts in through
  // `authOptions.rateLimit`.
  const optedIn = () => runtimeOptions({ authOptions: { rateLimit: { storage: 'database' } } })

  it('the adapter keeps unique exactly the fields the runtime plugins declare unique', () => {
    expect(uniqueFields(adapterOptions())).toStrictEqual(uniqueFields(optedIn()))
    expect(uniqueFields(adapterOptions())).toContain('organization.slug')
  })

  it('the component schema owns every table the runtime plugins write', () => {
    expect(Object.keys(authSchema.tables)).toEqual(expect.arrayContaining(tableNames(optedIn())))
  })

  it('declares in schema.ts exactly the fields the runtime plugins write, table by table', () => {
    // A plugin option that adds a field (lastLoginMethod's `storeInDatabase`,
    // say) must land in the component schema too, or every write fails
    // validation; a field nothing writes is dead weight. Better Auth's `id`
    // is Convex's `_id`, so it never appears on either side.
    const schemaTables = authSchema.tables as unknown as Record<string, { validator: { fields: Record<string, unknown> } }>
    for (const table of Object.values(getAuthTables(optedIn()))) {
      const runtimeFields = Object.entries(table.fields).map(([key, field]) => field.fieldName ?? key).sort()
      const schemaFields = Object.keys(schemaTables[table.modelName]!.validator.fields).sort()
      expect(schemaFields, `schema.ts "${table.modelName}"`).toStrictEqual(runtimeFields)
    }
  })
})
