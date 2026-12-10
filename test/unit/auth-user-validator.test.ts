import { describe, expect, it } from 'vitest'
import { vAuthUser } from '../../src/convex/auth/validators'
import { tables } from '../../src/convex/components/backend/schema/auth.tables'

// `getAuthUser` answers the component's `user` row through a real validator:
// a field the table gains and the validator lacks would make the query throw
// for every signed-in caller, and one the validator keeps beyond the table
// would never arrive.
describe('getAuthUser\'s validator', () => {
  const table = (tables.user.validator as unknown as { fields: Record<string, { kind: string, isOptional: string }> }).fields
  const answered = vAuthUser.fields as unknown as Record<string, { kind: string, isOptional: string }>

  it('lists every field of the user table but the recovery-code hash, and the system fields', () => {
    const expected = [...Object.keys(table).filter(key => key !== 'recoveryCodeHash'), '_id', '_creationTime'].sort()
    expect(Object.keys(answered).sort()).toEqual(expected)
  })

  it('takes each field as the table stores it', () => {
    for (const [key, validator] of Object.entries(table)) {
      if (key === 'recoveryCodeHash') continue
      expect({ key, kind: answered[key]!.kind, optional: answered[key]!.isOptional }).toEqual({ key, kind: validator.kind, optional: validator.isOptional })
    }
  })
})
