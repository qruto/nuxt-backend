/**
 * Who is here: Convex's presence component, behind the backend's sign-in.
 * A heartbeat counts the signed-in account, never an id the browser names;
 * the room token it hands back is what lists the room, so only someone the
 * room let in reads who else is there, by name.
 *
 * Experimental: it follows the presence component's pre-1.0 shapes, so this
 * entry's shape may change in a minor release.
 *
 * @module
 * @experimental
 */
import type { Presence } from '@convex-dev/presence'
import { v } from 'convex/values'
import type { FunctionReference, GenericActionCtx, GenericDataModel, GenericMutationCtx, RegisteredMutation, RegisteredQuery } from 'convex/server'
import { identityOf } from '../core/caller.js'
import { backendError, getBackendError } from '../core/errors.js'
import { fromMounted } from '../core/mounted.js'
import { callerId, packagedBuilders } from '../core/packaged.js'
import { createAccessReads } from '../core/policy.js'
import type { RegisteredDataModel } from '../core/register.js'

/** The presence component's handle, `components.presence`. */
type PresenceComponent = ConstructorParameters<typeof Presence>[0]

/** The component handles presence reads. */
export interface PresenceComponents {
  presence: PresenceComponent
  backend: { adapter: { findOne: FunctionReference<'query', 'internal'> } }
}

/** Who a room may let in, asked on every heartbeat. */
export interface PresenceRoomCheck {
  /** The room the browser names, as `useRoomPresence` was given it. */
  roomId: string
  /** The signed-in account. */
  userId: string
  /** Its identity claims: its role, its active workspace (`activeOrganizationId`) and the rest. */
  claims: Record<string, unknown>
}

/** The `presence` key of `defineBackend`. */
export interface PresenceOptions {
  /**
   * Whether a signed-in account may join a room, with the mutation's `ctx` to read your tables by. Unset, every signed-in
   * account may join any room but `workspace:<id>`; refuse one by returning
   * `false`, and the heartbeat answers `forbidden`. Rooms are the app's own
   * strings, such as a document's id. It runs on heartbeats only, so it lets
   * people in but never takes anyone out: the mutation that takes access away
   * also calls `backend.presence.removeRoomUser`.
   *
   * `workspace:<id>` is a workspace's own room: it lets in the members the
   * workspace has now, whatever this answers, and loses a removed one by
   * itself. For a room of your own, read the membership the same way: a
   * removed member's claims can still name the workspace for a while.
   *
   * @example
   * ```ts
   * canJoin: async ({ roomId, userId }, ctx) => {
   *   const id = ctx.db.normalizeId('docs', roomId)
   *   const doc = id && await ctx.db.get('docs', id)
   *   return Boolean(doc && await ctx.runQuery(components.backend.adapter.findOne, {
   *     model: 'member',
   *     where: [{ field: 'organizationId', value: doc.workspaceId }, { field: 'userId', value: userId }],
   *   }))
   * }
   * ```
   */
  canJoin?: (room: PresenceRoomCheck, ctx: GenericMutationCtx<RegisteredDataModel>) => boolean | Promise<boolean>
  /** How many people a room lists at most. Default 50. */
  limit?: number
}

/** One person in a room, as `useRoomPresence` and the base module's `<FacePile>` read it. */
export interface RoomMember {
  userId: string
  online: boolean
  lastDisconnected: number
  /** Their name, when the account has one. */
  name?: string
  /** Their picture, when the account has one. */
  image?: string
}

/**
 * Who is here, `backend.presence`: the component's client, for a room of
 * your own (`listRoom`, `listUser`, `removeRoomUser`, `removeRoom`),
 * which checks no sign-in. A refused heartbeat leaves the person in the
 * room, with a room token that still lists it: `removeRoomUser`, called
 * from the mutation that takes their access away, takes them out, and
 * `listRoomMembers` then refuses them.
 */
export interface BackendPresence extends Omit<Presence, 'component'> {
  /** The functions `useRoomPresence` calls, which `nuxt-backend/api` exports. */
  api: {
    /**
     * The room's people, by the room token a heartbeat handed back: who is online first, as the component orders them.
     * Signed out, as an administrator acting as someone, or once `removeRoomUser` took the caller out of the room, it lists nobody and refuses.
     */
    listRoomMembers: RegisteredQuery<'public', { roomToken: string }, Promise<RoomMember[]>>
    /** Keep the signed-in account in a room. The browser's `userId` is checked against the account, never trusted. */
    sendHeartbeat: RegisteredMutation<'public', { roomId: string, userId: string, sessionId: string, interval: number }, Promise<{ roomToken: string, sessionToken: string }>>
    /** Leave the room the session token names, as a tab closes. */
    leaveRoom: RegisteredMutation<'public', { sessionToken: string }, Promise<null>>
  }
}

/** The error of a call into a presence component the app did not mount. */
const notMounted = (why: string) => backendError('unavailable', { service: 'presence', reason: 'not_configured' }, `[nuxt-backend] The \`presence\` key of defineBackend needs Convex's presence component: install it with \`pnpm add @convex-dev/presence\` and mount it in convex.config.ts. (${why})`)

/**
 * The component's client, over the functions the component exports. The
 * client class of `@convex-dev/presence` is the same thin wrapper, but the
 * package is an optional peer: a static import would break an app without it,
 * and Convex runs `import()` in actions only, never in the query and the
 * mutations that need it here.
 */
function presenceClient({ public: fn }: PresenceComponent): Presence {
  const client: Pick<Presence, keyof Presence> = {
    heartbeat: (ctx, roomId, userId, sessionId, interval) => fromMounted(ctx.runMutation(fn.heartbeat, { roomId, userId, sessionId, interval }), notMounted),
    list: (ctx, roomToken, limit) => fromMounted(ctx.runQuery(fn.list, { roomToken, limit }), notMounted),
    updateRoomUser: (ctx, roomId, userId, data) => fromMounted(ctx.runMutation(fn.updateRoomUser, { roomId, userId, data }), notMounted),
    disconnect: (ctx, sessionToken) => fromMounted(ctx.runMutation(fn.disconnect, { sessionToken }), notMounted),
    listRoom: (ctx, roomId, onlineOnly, limit) => fromMounted(ctx.runQuery(fn.listRoom, { roomId, onlineOnly, limit }), notMounted),
    listUser: (ctx, userId, onlineOnly, limit) => fromMounted(ctx.runQuery(fn.listUser, { userId, onlineOnly, limit }), notMounted),
    removeRoomUser: (ctx, roomId, userId) => fromMounted(ctx.runMutation(fn.removeRoomUser, { roomId, userId }), notMounted),
    removeRoom: (ctx, roomId) => fromMounted(ctx.runMutation(fn.removeRoom, { roomId }), notMounted),
  }
  // The class keeps its component handle private, the one thing the methods above leave out.
  return client as Presence
}

/** The rooms `leaveRooms` reads at a time. */
const ROOMS_READ = 100

/**
 * Take an erased account out of every room it was in, online or not, and
 * empty the rooms of the workspaces deleted with it. Running it again does
 * no harm. A presence component the app never mounted holds nothing.
 *
 * @internal
 */
export async function leaveRooms(presence: BackendPresence, ctx: GenericActionCtx<GenericDataModel>, { userId, deleted }: { userId: string | undefined, deleted: readonly string[] }): Promise<void> {
  try {
    for (const id of deleted) await presence.removeRoom(ctx, `workspace:${id}`)
    if (!userId) return
    for (let rooms = await presence.listUser(ctx, userId, false, ROOMS_READ); rooms.length > 0; rooms = await presence.listUser(ctx, userId, false, ROOMS_READ)) {
      for (const { roomId } of rooms) await presence.removeRoomUser(ctx, roomId, userId)
    }
  }
  catch (error) {
    if ((getBackendError(error)?.data as { reason?: string } | undefined)?.reason !== 'not_configured') throw error
  }
}

/** One person in a room, as `listRoomMembers` answers it ({@link RoomMember}). */
const vRoomMember = v.object({ userId: v.string(), online: v.boolean(), lastDisconnected: v.number(), name: v.optional(v.string()), image: v.optional(v.string()) })

/** The fewest and most heartbeat intervals the server accepts, in milliseconds. */
const INTERVAL = { min: 1_000, max: 5 * 60_000 }
/** The longest room id: a document's id or a key of the app's own. */
const ROOM_ID_MAX = 256
/** The most people `listRoomMembers` reads to find the caller in a room fuller than its `limit`. */
const MEMBER_CHECK_MAX = 1_000
/**
 * How many live sessions one person holds in one room at most. Two tabs share
 * a place once in this many times, and taking a person out of a room deletes
 * every one of theirs in one mutation, which this keeps far inside its limits.
 */
const PLACES = 200
/** A workspace's own room, by the workspace's id. A longer name, such as `workspace:<id>:board`, is the app's. */
const WORKSPACE_ROOM = /^workspace:(\w+)$/

/**
 * The component's session for a tab: one of the person's {@link PLACES} in
 * the room, by a hash of the id the browser gave the tab (FNV-1a). The
 * component keeps every session it is told of and lists none, so a count
 * would cost each heartbeat a read of our own; a place costs nothing. Past
 * the last one a tab shares the place of another, and the person still shows
 * as here. When one of two tabs in a place leaves, the other's next heartbeat
 * takes it again.
 */
function sessionPlace(roomId: string, userId: string, sessionId: string): string {
  let hash = 0x811C9DC5
  for (let at = 0; at < sessionId.length; at++) hash = Math.imul(hash ^ sessionId.charCodeAt(at), 0x01000193)
  return JSON.stringify([roomId, userId, (hash >>> 0) % PLACES])
}

/**
 * Who is here, for a page, a document or a workspace: Convex's presence
 * component (`@convex-dev/presence`, mounted as `presence` in
 * `convex.config.ts`) behind the backend's sign-in. `defineBackend` builds
 * it from its `presence` key, and `useRoomPresence(roomId)` keeps the
 * signed-in person in the room and lists who else is there.
 */
export function setupPresence(components: PresenceComponents, options: PresenceOptions = {}): BackendPresence {
  const presence = presenceClient(components.presence)
  const limit = options.limit ?? 50
  if (!Number.isInteger(limit) || limit < 1 || limit > 200) throw new TypeError('[nuxt-backend] defineBackend: `presence.limit` is a whole number from 1 to 200.')
  const findUser = components.backend.adapter.findOne
  const reads = createAccessReads(findUser)
  // The builders touch no auth table until the first call: setupPresence itself reads none.
  const fn = packagedBuilders({ components: components as never })

  // Being in a room is the person's own: an administrator acting as them is refused, and shows up nowhere.
  const sendHeartbeat = fn.mutation('presence:sendHeartbeat', {
    policy: { access: 'user', sensitive: true },
    // A heartbeat beats every few seconds while a room is open: it spends no `write`.
    limit: false,
    args: { roomId: v.string(), userId: v.string(), sessionId: v.string(), interval: v.number() },
    returns: v.object({ roomToken: v.string(), sessionToken: v.string() }),
    handler: async (ctx, { roomId, userId, sessionId, interval }) => {
      const caller = await callerId(ctx)
      if (userId !== caller) throw backendError('forbidden', { reason: 'presence_user' }, '[nuxt-backend] presence:sendHeartbeat: a heartbeat counts the signed-in account only.')
      if (!roomId || roomId.length > ROOM_ID_MAX) throw backendError('invalid_input', { field: 'roomId' }, `[nuxt-backend] presence:sendHeartbeat: a room id of 1 to ${ROOM_ID_MAX} characters.`)
      if (!sessionId || sessionId.length > 128) throw backendError('invalid_input', { field: 'sessionId' }, '[nuxt-backend] presence:sendHeartbeat: a session id of 1 to 128 characters.')
      const refused = () => backendError('forbidden', { reason: 'presence_room' }, `[nuxt-backend] presence:sendHeartbeat: ${JSON.stringify(roomId)} does not let this account in.`)
      // From the member table: a removed member's token names the workspace until it is renewed, and their open tab keeps beating.
      const workspaceId = WORKSPACE_ROOM.exec(roomId)?.[1]
      if (workspaceId && !await reads.memberRole(ctx, caller, workspaceId)) throw refused()
      if (options.canJoin) {
        const claims = await identityOf(ctx) as unknown as Record<string, unknown>
        if (!await options.canJoin({ roomId, userId: caller, claims }, ctx as unknown as GenericMutationCtx<RegisteredDataModel>)) throw refused()
      }
      return presence.heartbeat(ctx, roomId, caller, sessionPlace(roomId, caller, sessionId), Math.min(INTERVAL.max, Math.max(INTERVAL.min, interval)))
    },
  })

  // A token outlives the sign-in that earned it: names and pictures go to a signed-in caller only, in person.
  const listRoomMembers = fn.query('presence:listRoomMembers', {
    policy: { access: 'user', sensitive: true },
    args: { roomToken: v.string() },
    returns: v.array(vRoomMember),
    handler: async (ctx, { roomToken }): Promise<RoomMember[]> => {
      const caller = await callerId(ctx)
      // The token is the room's, shared by everyone in it, and outlives a removal: the caller must still be in the room.
      const people = await presence.list(ctx, roomToken, limit)
      const inRoom = (rows: typeof people) => rows.some(row => row.userId === caller)
      if (!inRoom(people) && (people.length < limit || !inRoom(await presence.list(ctx, roomToken, MEMBER_CHECK_MAX)))) {
        throw backendError('forbidden', { reason: 'presence_room' }, '[nuxt-backend] presence:listRoomMembers: the caller is not in this room.')
      }
      return Promise.all(people.map(async ({ userId, online, lastDisconnected }) => {
        const user = await ctx.runQuery(findUser, { model: 'user', where: [{ field: '_id', value: userId }] }) as { name?: unknown, image?: unknown } | null
        return {
          userId,
          online,
          lastDisconnected,
          ...(typeof user?.name === 'string' && user.name ? { name: user.name } : {}),
          ...(typeof user?.image === 'string' && user.image ? { image: user.image } : {}),
        }
      }))
    },
  })

  // The session token is the capability: a tab that closes after its sign-in ended still leaves the room.
  const leaveRoom = fn.mutation('presence:leaveRoom', {
    policy: { access: 'public' },
    args: { sessionToken: v.string() },
    returns: v.null(),
    handler: async (ctx, { sessionToken }) => presence.disconnect(ctx, sessionToken),
  })

  return Object.assign(presence, { api: { listRoomMembers, sendHeartbeat, leaveRoom } })
}
