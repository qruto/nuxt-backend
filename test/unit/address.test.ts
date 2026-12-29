import { describe, expect, it } from 'vitest'
import { addressProblem } from '../../src/convex/core/address'

describe('addressProblem', () => {
  it.each([
    'ana@acme.com',
    'ana.maria+news@mail.acme.co.uk',
    'o\'brien_99@acme-inc.io',
    'ANA@ACME.COM',
    'ana@xn--bcher-kva.xn--p1ai',
    `${'a'.repeat(64)}@acme.com`,
  ])('takes %s', (address) => {
    expect(addressProblem(address)).toBeNull()
  })

  it.each([
    '',
    'ana',
    'ana@',
    '@acme.com',
    'ana@acme',
    'ana@acme.c',
    'ana@acme..com',
    'ana@.acme.com',
    'ana@acme.com.',
    'ana@-acme.com',
    'ana..maria@acme.com',
    '.ana@acme.com',
    'ana.@acme.com',
    'ana@bob@acme.com',
    'ana@acme.com,bob@acme.com',
    'ana@acme.com\nbob@acme.com',
    'Ana <ana@acme.com>',
    'ana maria@acme.com',
    'ana@acme_inc.com',
    'ana@127.0.0.1',
    'аna@acme.com',
    `${'a'.repeat(65)}@acme.com`,
    `ana@${'a.'.repeat(130)}com`,
  ])('calls %j malformed', (address) => {
    expect(addressProblem(address)).toBe('malformed')
  })

  it.each(['ana@example.com', 'ana@mail.example.org', 'ana@acme.test', 'ana@acme.example', 'ana@TEST.com'])('calls %s reserved', (address) => {
    expect(addressProblem(address)).toBe('reserved')
  })

  it.each(['ana@myexample.com', 'ana@contest.com', 'ana@latest.com'])('takes %s, which only looks like a reserved one', (address) => {
    expect(addressProblem(address)).toBeNull()
  })
})
