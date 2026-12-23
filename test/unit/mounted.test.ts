import { describe, expect, it } from 'vitest'
import { fromMounted } from '../../src/convex/core/mounted'

const refusal = (why: string) => new Error(`install and mount it (${why})`)

describe('fromMounted', () => {
  it('answers what the component answered', async () => {
    await expect(fromMounted(Promise.resolve(3), refusal)).resolves.toBe(3)
  })

  // What a local deployment answered on 2026-12-15 (convex 1.51.2), and convex-test.
  it.each([
    ['a query or a mutation', 'Child component \'presence\' does not export \'public.list\''],
    ['an action', 'Couldn\'t resolve agent.threads.createThread'],
    ['convex-test', 'Component "presence" is not registered on this `convexTest` instance. Call it first.'],
  ])('names the missing mount when called from %s', async (_, message) => {
    await expect(fromMounted(Promise.reject(new Error(message)), refusal)).rejects.toThrow(`install and mount it (${message})`)
  })

  it('passes any other failure as it is', async () => {
    const error = new Error('Too many reads')
    await expect(fromMounted(Promise.reject(error), refusal)).rejects.toBe(error)
  })
})
