/**
 * Storage, search, workflows and presence: the names of `nuxt-backend/data`. What registers functions is `backend` of `nuxt-backend/server`: `defineBackend` takes `storage` and `presence`, and `backend.search`, `backend.retention` and `backend.workflows` hold the rest.
 *
 * @module
 */
export type { RoomMember, PresenceOptions } from '../data/presence.js'
export { search } from '../data/search.js'
export type { SearchOptions } from '../data/search.js'
export { DEFAULT_ACCEPTED_TYPES, DEFAULT_MAX_FILE_SIZE, MAX_SIGNED_URL_TTL, SIGNED_URL_TTL, sniffContentType, stripImageMetadata } from '../data/storage.js'
export type { AcceptUploadOptions, FileOwner, ResolvedShareLink, ShareableOptions, ShareLink, StoredFile } from '../data/storage.js'
export type { WorkflowId, WorkflowStatus } from '../data/workflows.js'
export type { StorageOptions } from '../core/options.js'
