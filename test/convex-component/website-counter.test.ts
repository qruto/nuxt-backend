/// <reference types="vite/client" />
import counterTest from '@convex-dev/sharded-counter/test'
import { defineSchema, makeFunctionReference, type FunctionReference } from 'convex/server'
import { asUser, backendTest } from 'nuxt-backend/test'
import { expect, test } from 'vitest'

// The docs demos' counters (website/backend/counter.ts): an account's are in
// its export, and its erasure deletes them.

const testApp = backendTest(defineSchema({}), import.meta.glob(['../../website/backend/counter.ts', '../../website/backend/_generated/*.js']), { mounts: { shardedCounter: counterTest } })

const increment = makeFunctionReference<'mutation', { name: string, by: number }>('counter:increment')
const get = makeFunctionReference<'query', { name: string }, { value: number }>('counter:get')
const internal = <Kind extends 'query' | 'mutation'>(path: string) => makeFunctionReference<Kind>(path) as unknown as FunctionReference<Kind, 'internal'>

test('an account\'s counters are in its export, and its erasure deletes them and no one else\'s', async () => {
  const t = testApp()
  const ada = await asUser(t)
  const grace = await asUser(t)
  await ada.mutation(increment, { name: 'demo', by: 3 })
  await ada.mutation(increment, { name: 'server', by: 2 })
  await grace.mutation(increment, { name: 'demo', by: 5 })
  expect(await t.query(internal<'query'>('counter:exportFor'), { userId: ada.userId })).toEqual({ demo: 3, server: 2 })
  expect(await t.mutation(internal<'mutation'>('counter:forgetFor'), { userId: ada.userId, email: ada.email })).toEqual({ done: true })
  expect(await t.query(internal<'query'>('counter:exportFor'), { userId: ada.userId })).toEqual({ demo: 0, server: 0 })
  expect(await grace.query(get, { name: 'demo' })).toMatchObject({ value: 5 })
  expect(await t.mutation(internal<'mutation'>('counter:forgetFor'), { email: ada.email })).toEqual({ done: true })
})
