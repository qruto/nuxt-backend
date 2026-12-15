/**
 * Test helpers for an app's Vue side — `nuxt-backend/test-utils`:
 * {@link createBackendMock}, a fake backend and session that the package's
 * composables and components, and the base module's, read in a component or
 * page test; {@link resetBackendMock}, which forgets it;
 * {@link backendMockProvides}, what a plain `mount()` provides it with;
 * {@link backendVitest}, the Vitest preset that points them at it, so a
 * test needs no `vi.mock`, and lets `nuxt-backend/test` run where the
 * package is installed; {@link unawaited}, a composable's return without
 * the wait for its server read; and {@link renderEmail}, which renders an email
 * the package sends with the `email` options of your `defineBackend`. Your
 * Convex functions are tested with `nuxt-backend/test` instead.
 *
 * Experimental: the mock answers the way the auth and billing flows answer
 * today, and follows them as they move.
 *
 * @module
 * @experimental
 */
export { backendVitest } from './vitest.js'
export { renderEmail, type RenderEmailOptions } from './email.js'
export {
  backendMockProvides,
  createBackendMock,
  resetBackendMock,
  type BackendMock,
  type BackendMockCall,
  type BackendMockInit,
  type BackendMockInvitation,
  type BackendMockName,
  type BackendMockState,
  type BackendMockUser,
  type BackendMockWorkspace,
} from './mock.js'
export { unawaited } from './unawaited.js'
