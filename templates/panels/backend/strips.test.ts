import { asUser, backendTest } from 'nuxt-backend/test'
import { expect, test } from 'vitest'
import { api, internal } from './_generated/api'
import schema from './schema'

// The strip functions on convex-test, with every component the scaffold
// mounts and a real session for each caller. No provider is called, and no
// queued work runs: a new workspace's free plan has not started yet, so a
// strip waits for its credits.
const testApp = backendTest(schema, import.meta.glob('./**/*.ts'))

test('a strip belongs to the workspace it was made in', async () => {
  const t = testApp()
  const ada = await asUser(t)
  const grace = await asUser(t)
  const id = await ada.mutation(api.strips.create, { idea: 'A cat learns to surf' })
  expect(await ada.query(api.strips.get, { id })).toMatchObject({ idea: 'A cat learns to surf' })
  expect(await grace.query(api.strips.get, { id })).toBeNull()
})

test('a strip waits for credits', async () => {
  const ada = await asUser(testApp())
  const id = await ada.mutation(api.strips.create, { idea: 'A cat learns to surf' })
  // The new workspace's free-plan credits have not landed yet: its start is
  // queued, and the test runs no queued work. The strip joins the line
  // holding nothing, and its job takes the credits when its turn comes.
  await ada.mutation(api.strips.generate, { id })
  const strip = await ada.query(api.strips.get, { id })
  expect(strip).toMatchObject({ status: 'queued', jobId: expect.any(String) })
  expect(await ada.query(api.jobs.getJob, { jobId: strip!.jobId! })).toMatchObject({ status: 'queued', charged: 0 })
})

test('a strip is deleted by its author or the workspace\'s owner, and never while it waits to be drawn', async () => {
  const t = testApp()
  const ada = await asUser(t)
  const grace = await asUser(t, { workspace: ada.workspaceId! })
  const idea = 'A cat learns to surf'
  const theirs = await grace.mutation(api.strips.create, { idea })
  const own = await ada.mutation(api.strips.create, { idea })
  expect(await grace.query(api.strips.get, { id: own })).toMatchObject({ canDelete: false })
  await expect(grace.mutation(api.strips.remove, { id: own })).rejects.toMatchObject({ data: { code: 'forbidden', reason: 'not_yours' } })
  await ada.mutation(api.strips.generate, { id: own })
  await expect(ada.mutation(api.strips.remove, { id: own })).rejects.toMatchObject({ data: { code: 'invalid_input', reason: 'still_drawing' } })
  expect(await ada.query(api.strips.get, { id: theirs })).toMatchObject({ canDelete: true })
  await ada.mutation(api.strips.remove, { id: theirs })
  expect(await grace.query(api.strips.get, { id: theirs })).toBeNull()
})

test('a deleted workspace takes its strips along, and no other\'s', async () => {
  const t = testApp()
  const ada = await asUser(t)
  const grace = await asUser(t)
  const gone = await ada.mutation(api.strips.create, { idea: 'A cat learns to surf' })
  const kept = await grace.mutation(api.strips.create, { idea: 'A dog learns to sail' })
  const { workspaceId } = (await ada.query(api.strips.get, { id: gone }))!
  await t.mutation(internal.strips.eraseFor, { workspaceId })
  expect(await ada.query(api.strips.get, { id: gone })).toBeNull()
  expect(await grace.query(api.strips.get, { id: kept })).toMatchObject({ idea: 'A dog learns to sail' })
})
