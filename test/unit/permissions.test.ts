import { describe, expect, it, vi } from 'vitest'
import { checkPermissions, requireDeclared, RESERVED_RESOURCES } from '../../src/convex/core/permissions'

// The app's permissions (`defineBackend({ permissions })`): what a name and a
// label may be, checked when backend.ts is evaluated, so a mistake fails the
// push.

describe('checkPermissions', () => {
  it('keeps the app\'s order, and knows its names only', () => {
    const permissions = checkPermissions({ 'strips:write': 'Create and change comic strips', 'strips:read': 'strips.read' })
    expect(permissions.list).toEqual([
      { name: 'strips:write', label: 'Create and change comic strips' },
      { name: 'strips:read', label: 'strips.read' },
    ])
    expect(permissions.has('strips:read')).toBe(true)
    expect(permissions.has('strips:delete')).toBe(false)
    expect(permissions.has('constructor')).toBe(false)
  })

  it('is empty for an app that declares none', () => {
    expect(checkPermissions().list).toEqual([])
  })

  it.each(['write', 'Strips:write', 'strips:', ':write', 'strips write', 'strips:*', '*', 'strips:write ', '1strips:write', `strips:${'a'.repeat(60)}`])('refuses the name %j', (name) => {
    expect(() => checkPermissions({ [name]: 'A label' })).toThrow('is a resource and an action in lower case')
  })

  it.each(['strips:write', 'comic-strips:write', 'comic_strips:read', 'strips:panels:write'])('takes the name %j, which an OAuth scope can be too', (name) => {
    expect(checkPermissions({ [name]: 'A label' }).has(name)).toBe(true)
    // RFC 6749, 3.3: printable ASCII with no space, quote or backslash.
    expect(name).toMatch(/^[\x21\x23-\x5B\x5D-\x7E]+$/)
  })

  it.each(RESERVED_RESOURCES)('keeps %s for the package', (resource) => {
    expect(() => checkPermissions({ [`${resource}:write`]: 'A label' })).toThrow('is the package\'s own')
  })

  it.each([['nothing', ''], ['spaces', '  '], ['too much', 'a'.repeat(201)], ['no text', 1 as unknown as string]])('refuses a label that is %s', (_, label) => {
    expect(() => checkPermissions({ 'strips:write': label })).toThrow('needs what a person reads beside its checkbox')
  })

  it('takes a hundred, and no more', () => {
    const many = (count: number) => Object.fromEntries(Array.from({ length: count }, (_, index) => [`strips:a${index}`, 'A label']))
    expect(checkPermissions(many(100)).list).toHaveLength(100)
    expect(() => checkPermissions(many(101))).toThrow('at most 100, not 101')
  })
})

describe('requireDeclared', () => {
  const permissions = checkPermissions({ 'strips:read': 'Read strips', 'strips:write': 'Change strips' })

  it('answers a declared name', () => {
    expect(requireDeclared(permissions, 'strips:write', 'defineApi')).toBe('strips:write')
  })

  it('refuses any other, naming those there are', () => {
    expect(() => requireDeclared(permissions, 'strips:delete', 'defineApi')).toThrow('[nuxt-backend] defineApi: "strips:delete" is none of the app\'s permissions. Name one of `permissions` in defineBackend: strips:read, strips:write.')
    expect(() => requireDeclared(checkPermissions(), undefined, 'defineApi')).toThrow('Declare it under `permissions` in defineBackend.')
  })
})

describe('defineBackend({ permissions })', () => {
  it('fails the push on a name that cannot work', async () => {
    vi.resetModules()
    const { defineBackend } = await import('nuxt-backend/server')
    expect(() => defineBackend({ permissions: { 'billing:manage': 'Change the plan' } })).toThrow('defineBackend: the permission "billing:manage" starts with `billing`')
  })
})
