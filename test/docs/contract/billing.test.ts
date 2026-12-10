import { describe, expect, it } from 'vitest'
import { isSeatLikeQuota, SEAT_WORDS } from '#hub/catalog'
import { read } from '../helpers'

// The docs contract (shared.ts says what it holds) for billing: the billing
// section of /settings, and plan quotas that never count people.

describe('the billing section of /settings', () => {
  // The Manage subscriptions page lists the panel's states, the provider's
  // cancellation reasons and the neutral benefit kinds by hand: each list is
  // held to the code it describes, in order where the order means something.
  const page = read('website/content/docs/04.build/2.billing/5.subscriptions/index.md')
  const start = page.indexOf('## The billing section of /settings')
  const section = page.slice(start, page.indexOf('\n## ', start))
  /** The members of a string-literal union, read off its declaration. */
  const unionMembers = (file: string, name: string): string[] => {
    const source = read(file)
    const start = source.indexOf(`export type ${name}`)
    expect(start, `${file} declares ${name}`).toBeGreaterThan(-1)
    return [...source.slice(start, source.indexOf('\n\n', start)).matchAll(/'([^']+)'/g)].map(match => match[1]!)
  }

  it('lists the plan states in the order the section tries them', () => {
    const order = read('src/runtime/billing/composables/use-billing-section.ts').match(/export const PLAN_STATES = \[([^\]]+)\] as const/)?.[1]
    expect(order).toBeTruthy()
    const states = [...order!.matchAll(/'([a-z_]+)'/g)].map(match => match[1]!)
    const rows = [...section.matchAll(/^\| [^|]*\(`([a-z_]+)`\) \|/gm)].map(match => match[1]!)
    expect(rows).toEqual(states)
  })

  it('names every cancellation reason the provider takes', () => {
    const listed = section.match(/cancellation's reason \(([^)]+)\)/)?.[1] ?? ''
    expect([...listed.matchAll(/`([a-z_]+)`/g)].map(match => match[1]!).sort())
      .toEqual(unionMembers('src/runtime/billing/composables/use-billing.ts', 'CancellationReason').sort())
  })

  it('lists every benefit kind, and only those', () => {
    const table = section.slice(section.indexOf('### What the plan includes'))
    // The rows under the header, whose first cell names the `kind` column.
    const kinds = [...table.slice(table.indexOf('|---')).matchAll(/^\| `([a-z_]+)` \|/gm)].map(match => match[1]!)
    // One declaration, the server's record type: the client restates none, and reads a benefit as the server's.
    expect(unionMembers('src/convex/billing/types/records.ts', 'BenefitKind')).toEqual(kinds)
    const client = read('src/runtime/billing/composables/use-billing.ts')
    expect(client).not.toMatch(/export (type|interface) (BenefitKind|EntitlementBenefit|EntitlementMeter)\b/)
    expect(client).toMatch(/^import type \{[^}]*\bEntitlementBenefit\b[^}]*\} from '\.\.\/\.\.\/\.\.\/convex\/billing\/types\/records\.js'$/m)
  })
})

describe('plan quotas never count people', () => {
  // Every page that says which quotas the sync refuses lists the words the
  // check refuses, all of them, in the order the code keeps them.
  const listed = `quota on ${SEAT_WORDS.slice(0, -1).join(', ')} or ${SEAT_WORDS.at(-1)}`

  it.each([
    'website/content/docs/04.build/2.billing/5.subscriptions/3.quotas.md',
    'website/content/docs/04.build/2.billing/3.catalog.md',
    'skills/nuxt-backend-billing/SKILL.md',
    'SECURITY.md',
  ])('%s lists the people the check refuses', (file) => {
    expect(read(file).replace(/\s+/g, ' ')).toContain(listed)
  })

  it('refuses every word listed', () => {
    for (const word of SEAT_WORDS) expect(isSeatLikeQuota(word), word).toBe(true)
  })
})
