/// <reference types="vite/client" />
import { beforeEach, describe, expect, test } from 'vitest'
import { actionGeneric, componentsGeneric, defineSchema, makeFunctionReference, mutationGeneric, queryGeneric } from 'convex/server'
import { v } from 'convex/values'
import presenceTest from '@convex-dev/presence/test'
import { asUser, backendTest } from 'nuxt-backend/test'
import { leaveRooms, setupPresence } from '#hub/presence'

// Who is here, behind the backend's sign-in: a heartbeat counts the signed-in
// account, the room may refuse it, and the room lists its people by name.

const components = componentsGeneric() as any
const open = setupPresence(components)
const guarded = setupPresence(components, {
  // By the claims alone, which outlive a removal.
  canJoin: ({ roomId, claims }) => !roomId.startsWith('workspace:') || roomId === `workspace:${String(claims.activeOrganizationId)}`,
})

const small = setupPresence(components, { limit: 1 })

const testApp = backendTest(defineSchema({}), {
  './_generated/api.js': () => Promise.resolve({}),
  './presence.js': () => Promise.resolve(open.api),
  './guarded.js': () => Promise.resolve({ sendHeartbeat: guarded.api.sendHeartbeat }),
  './small.js': () => Promise.resolve({ listRoomMembers: small.api.listRoomMembers }),
  './rooms.js': () => Promise.resolve({
    clear: mutationGeneric({ args: { roomId: v.string() }, handler: (ctx, { roomId }) => open.removeRoom(ctx, roomId) }),
    note: mutationGeneric({ args: { roomId: v.string(), userId: v.string() }, handler: (ctx, { roomId, userId }) => open.updateRoomUser(ctx, roomId, userId, { cursor: 3 }) }),
    people: queryGeneric({ args: { roomId: v.string(), onlineOnly: v.optional(v.boolean()) }, handler: (ctx, { roomId, onlineOnly }) => open.listRoom(ctx, roomId, onlineOnly) }),
    rooms: queryGeneric({ args: { userId: v.string() }, handler: (ctx, { userId }) => open.listUser(ctx, userId) }),
    erase: actionGeneric({ args: { userId: v.string(), deleted: v.array(v.string()) }, handler: (ctx, erased) => leaveRooms(open, ctx, erased) }),
    remove: mutationGeneric({ args: { roomId: v.string(), userId: v.string() }, handler: (ctx, { roomId, userId }) => open.removeRoomUser(ctx, roomId, userId) }),
  }),
}, { mounts: { presence: presenceTest } })

const refs = {
  list: makeFunctionReference<'query', { roomToken: string }, Array<{ userId: string, online: boolean, name?: string }>>('presence:listRoomMembers'),
  heartbeat: makeFunctionReference<'mutation', { roomId: string, userId: string, sessionId: string, interval: number }, { roomToken: string, sessionToken: string }>('presence:sendHeartbeat'),
  disconnect: makeFunctionReference<'mutation', { sessionToken: string }>('presence:leaveRoom'),
  small: makeFunctionReference<'query', { roomToken: string }, Array<{ userId: string }>>('small:listRoomMembers'),
  remove: makeFunctionReference<'mutation', { roomId: string, userId: string }>('rooms:remove'),
  erase: makeFunctionReference<'action', { userId: string, deleted: string[] }>('rooms:erase'),
  clear: makeFunctionReference<'mutation', { roomId: string }>('rooms:clear'),
  note: makeFunctionReference<'mutation', { roomId: string, userId: string }>('rooms:note'),
  people: makeFunctionReference<'query', { roomId: string, onlineOnly?: boolean }, Array<{ userId: string, online: boolean }>>('rooms:people'),
  rooms: makeFunctionReference<'query', { userId: string }, Array<{ roomId: string }>>('rooms:rooms'),
  guarded: makeFunctionReference<'mutation', { roomId: string, userId: string, sessionId: string, interval: number }, { roomToken: string, sessionToken: string }>('guarded:sendHeartbeat'),
}

/** The same functions in an app that never mounted the component. */
const unmountedApp = backendTest(defineSchema({}), {
  './_generated/api.js': () => Promise.resolve({}),
  './presence.js': () => Promise.resolve(open.api),
  './rooms.js': () => Promise.resolve({ erase: actionGeneric({ args: { userId: v.string(), deleted: v.array(v.string()) }, handler: (ctx, erased) => leaveRooms(open, ctx, erased) }) }),
})

let t: ReturnType<typeof testApp>
beforeEach(() => {
  t = testApp()
})

describe('presence behind the sign-in', () => {
  test('lists who joined a room, by name', async () => {
    const ada = await asUser(t, { name: 'Ada' })
    const grace = await asUser(t, { name: 'Grace' })
    const first = await ada.mutation(refs.heartbeat, { roomId: 'doc:1', userId: ada.userId, sessionId: 'tab-a', interval: 10_000 })
    await grace.mutation(refs.heartbeat, { roomId: 'doc:1', userId: grace.userId, sessionId: 'tab-g', interval: 10_000 })
    const people = await ada.query(refs.list, { roomToken: first.roomToken })
    expect(people.map(({ userId, online, name }) => ({ userId, online, name })).sort((a, b) => a.name!.localeCompare(b.name!))).toEqual([
      { userId: ada.userId, online: true, name: 'Ada' },
      { userId: grace.userId, online: true, name: 'Grace' },
    ])
  })

  test('refuses a heartbeat signed out', async () => {
    await expect(t.mutation(refs.heartbeat, { roomId: 'doc:1', userId: 'someone', sessionId: 's', interval: 10_000 })).rejects.toThrow(/unauthenticated|sign in/i)
  })

  test('lists nobody to a token held signed out', async () => {
    const ada = await asUser(t, { name: 'Ada' })
    const { roomToken } = await ada.mutation(refs.heartbeat, { roomId: 'doc:1', userId: ada.userId, sessionId: 'tab-a', interval: 10_000 })
    await expect(t.query(refs.list, { roomToken })).rejects.toThrow(/unauthenticated|sign in/i)
  })

  test('refuses the room token to someone taken out of the room, and to someone never in it', async () => {
    const ada = await asUser(t, { name: 'Ada' })
    const grace = await asUser(t, { name: 'Grace' })
    const { roomToken } = await ada.mutation(refs.heartbeat, { roomId: 'doc:1', userId: ada.userId, sessionId: 'tab-a', interval: 10_000 })
    await grace.mutation(refs.heartbeat, { roomId: 'doc:1', userId: grace.userId, sessionId: 'tab-g', interval: 10_000 })
    await t.mutation(refs.remove, { roomId: 'doc:1', userId: grace.userId })
    await expect(grace.query(refs.list, { roomToken })).rejects.toThrow(/not in this room/)
    const stranger = await asUser(t)
    await expect(stranger.query(refs.list, { roomToken })).rejects.toThrow(/not in this room/)
    expect((await ada.query(refs.list, { roomToken })).map(person => person.userId)).toEqual([ada.userId])
  })

  test('finds the caller in a room fuller than the list', async () => {
    const ada = await asUser(t)
    const grace = await asUser(t)
    const { roomToken } = await ada.mutation(refs.heartbeat, { roomId: 'doc:1', userId: ada.userId, sessionId: 'a', interval: 10_000 })
    await grace.mutation(refs.heartbeat, { roomId: 'doc:1', userId: grace.userId, sessionId: 'g', interval: 10_000 })
    for (const person of [ada, grace]) expect(await person.query(refs.small, { roomToken })).toHaveLength(1)
    await expect((await asUser(t)).query(refs.small, { roomToken })).rejects.toThrow(/not in this room/)
  })

  test('counts the signed-in account only, never an id the browser names', async () => {
    const ada = await asUser(t)
    const grace = await asUser(t)
    await expect(ada.mutation(refs.heartbeat, { roomId: 'doc:1', userId: grace.userId, sessionId: 's', interval: 10_000 })).rejects.toThrow(/presence_user|signed-in account only/)
  })

  test('sends no heartbeat for an administrator acting as someone', async () => {
    const admin = await asUser(t, { role: 'admin' })
    const visited = await asUser(t, { impersonatedBy: admin.userId })
    await expect(visited.mutation(refs.heartbeat, { roomId: 'doc:1', userId: visited.userId, sessionId: 's', interval: 10_000 })).rejects.toThrow(/impersonating|acting as/)
  })

  test('lets a room refuse an account', async () => {
    const ada = await asUser(t, { workspace: true })
    await expect(ada.mutation(refs.guarded, { roomId: 'workspace:elsewhere', userId: ada.userId, sessionId: 's', interval: 10_000 })).rejects.toThrow(/does not let this account in/)
    const own = await ada.mutation(refs.guarded, { roomId: `workspace:${ada.workspaceId}`, userId: ada.userId, sessionId: 's', interval: 10_000 })
    expect(own.roomToken).toEqual(expect.any(String))
  })

  test.each([['no `canJoin`', refs.heartbeat], ['a `canJoin` that trusts the claims', refs.guarded]])('keeps a removed member out of the workspace\'s own room, with %s', async (_name, heartbeat) => {
    const ada = await asUser(t, { workspace: true })
    const grace = await asUser(t, { workspace: ada.workspaceId })
    const beat = (person: typeof ada, sessionId: string) => person.mutation(heartbeat, { roomId: `workspace:${ada.workspaceId}`, userId: person.userId, sessionId, interval: 10_000 })
    const { roomToken } = await beat(ada, 'a')
    await beat(grace, 'g')
    expect(await grace.query(refs.list, { roomToken })).toHaveLength(2)
    await t.mutation(components.backend.adapter.deleteOne, { input: { model: 'member', where: [{ field: 'userId', value: grace.userId }] } })
    await t.mutation(refs.remove, { roomId: `workspace:${ada.workspaceId}`, userId: grace.userId })
    // The tab is still open, and so is the sign-in.
    await expect(beat(grace, 'g')).rejects.toThrow(/does not let this account in/)
    await expect(grace.query(refs.list, { roomToken })).rejects.toThrow(/not in this room/)
    // A room of the app's own is the app's to guard.
    await expect(grace.mutation(refs.heartbeat, { roomId: `workspace:${ada.workspaceId}:board`, userId: grace.userId, sessionId: 'g', interval: 10_000 })).resolves.toMatchObject({ roomToken: expect.any(String) })
  })

  test('refuses a room id it cannot keep', async () => {
    const ada = await asUser(t)
    await expect(ada.mutation(refs.heartbeat, { roomId: '', userId: ada.userId, sessionId: 's', interval: 10_000 })).rejects.toThrow(/room id/)
    await expect(ada.mutation(refs.heartbeat, { roomId: 'x'.repeat(257), userId: ada.userId, sessionId: 's', interval: 10_000 })).rejects.toThrow(/room id/)
  })

  test('shows someone who left as offline, with no sign-in needed to leave', async () => {
    const ada = await asUser(t, { name: 'Ada' })
    const grace = await asUser(t, { name: 'Grace' })
    const mine = await ada.mutation(refs.heartbeat, { roomId: 'doc:2', userId: ada.userId, sessionId: 'a', interval: 10_000 })
    const theirs = await grace.mutation(refs.heartbeat, { roomId: 'doc:2', userId: grace.userId, sessionId: 'g', interval: 10_000 })
    // The unload beacon carries no token.
    await t.mutation(refs.disconnect, { sessionToken: theirs.sessionToken })
    const people = await ada.query(refs.list, { roomToken: mine.roomToken })
    expect(people.find(person => person.userId === grace.userId)).toMatchObject({ online: false, name: 'Grace' })
    // Someone who left still reads the room they were in.
    expect(await grace.query(refs.list, { roomToken: theirs.roomToken })).toHaveLength(2)
  })

  test('hands out the component\'s client, for rooms of the app\'s own', async () => {
    const ada = await asUser(t)
    const grace = await asUser(t)
    const beat = (person: typeof ada, sessionId: string) => person.mutation(refs.heartbeat, { roomId: 'doc:3', userId: person.userId, sessionId, interval: 10_000 })
    const { roomToken } = await beat(ada, 'a')
    const { sessionToken } = await beat(grace, 'g')
    await t.mutation(refs.disconnect, { sessionToken })
    expect(await t.query(refs.people, { roomId: 'doc:3' })).toHaveLength(2)
    expect((await t.query(refs.people, { roomId: 'doc:3', onlineOnly: true })).map(person => person.userId)).toEqual([ada.userId])
    expect((await t.query(refs.rooms, { userId: grace.userId })).map(room => room.roomId)).toEqual(['doc:3'])
    await t.mutation(refs.note, { roomId: 'doc:3', userId: ada.userId })
    await t.mutation(refs.clear, { roomId: 'doc:3' })
    expect(await t.query(refs.people, { roomId: 'doc:3' })).toEqual([])
    await expect(ada.query(refs.list, { roomToken })).rejects.toThrow(/not in this room/)
  })

  test('an erased account leaves every room, online or not, and the rooms of its deleted workspaces empty', async () => {
    const ada = await asUser(t)
    const grace = await asUser(t)
    const join = (person: typeof ada, roomId: string) => person.mutation(refs.heartbeat, { roomId, userId: person.userId, sessionId: `${person.userId}-${roomId}`, interval: 10_000 })
    const rooms = Array.from({ length: 101 }, (_, n) => `doc:${n}`)
    for (const room of rooms) await join(ada, room)
    const left = await join(ada, `workspace:${ada.workspaceId}`)
    await ada.mutation(refs.disconnect, { sessionToken: left.sessionToken })
    await join(grace, 'doc:1')
    await t.action(refs.erase, { userId: ada.userId, deleted: [ada.workspaceId!] })
    expect(await t.query(refs.rooms, { userId: ada.userId })).toEqual([])
    expect((await t.query(refs.people, { roomId: 'doc:1' })).map(person => person.userId)).toEqual([grace.userId])
    expect(await t.query(refs.people, { roomId: `workspace:${ada.workspaceId}` })).toEqual([])
  })

  test('an erasure in an app that never mounted the component goes on', async () => {
    await expect(unmountedApp().action(refs.erase, { userId: 'someone', deleted: ['w1'] })).resolves.toBeNull()
  })

  test('says what to install and mount when the component is not mounted', async () => {
    const ada = await asUser(unmountedApp())
    await expect(ada.mutation(refs.heartbeat, { roomId: 'doc:1', userId: ada.userId, sessionId: 's', interval: 10_000 })).rejects.toThrow(/pnpm add @convex-dev\/presence.*mount it in convex\.config\.ts/)
    await expect(ada.query(refs.list, { roomToken: 'any' })).rejects.toThrow(/pnpm add @convex-dev\/presence/)
  })

  test('hands out its presence client as a plain object, which awaiting does not hold up', async () => {
    expect((open as unknown as { then?: unknown }).then).toBeUndefined()
    await expect(Promise.resolve(open)).resolves.toBe(open)
  })

  test('takes a limit from 1 to 200 only', () => {
    expect(() => setupPresence(components, { limit: 0 })).toThrow(/limit/)
    expect(() => setupPresence(components, { limit: 201 })).toThrow(/limit/)
  })
})
