/**
 * Storage, search, workflows and presence: the names of `nuxt-backend/data`. Files are wired by `defineBackend({ storage })` (`nuxt-backend/server`); search, retention and workflows are methods of `backend`.
 *
 * @module
 */
// Presence mounts a component of the app's own (`@convex-dev/presence`), so
// it keeps its setup until `defineBackend` mounts it too.
export { setupPresence } from '../data/presence.js'
export type { PresenceComponents, PresenceRoomCheck, PresenceSetup, RoomMember, SetupPresenceOptions } from '../data/presence.js'
export { defineSearch, search } from '../data/search.js'
export type { SearchConfig } from '../data/search.js'
export { DEFAULT_ACCEPTED_TYPES, DEFAULT_MAX_FILE_SIZE, SIGNED_URL_TTL_MAX_MS, SIGNED_URL_TTL_MS, sniffContentType, stripImageMetadata } from '../data/storage.js'
export type { AcceptUploadOptions, EnabledShareLink, FileOwner, MintedShareLink, ResolvedShareLink, ShareableOptions, ShareCtx, ShareLinkState, ShareMutationCtx, StorageQuota, StorageReadCtx, StorageWriteCtx, StoredFile, UploadSafety } from '../data/storage.js'
export { defineEmailSequence } from '../data/workflows.js'
export type { WorkflowId, WorkflowStatus } from '../data/workflows.js'
export type { StorageOptions } from '../core/options.js'
