import type { Rename } from '../index'
import { CONFIRM_TWO_FACTOR, ENDED_SESSIONS, JOINED_WORKSPACE, WORKSPACE_SLUGS } from './sections'

/** The identity a test signs in with: a write, and every `member` and `admin` function, now reads its session. */
export const SESSION_RENAMES: readonly Rename[] = [
  { release: '0.8.0', kind: 'export', from: 't.withIdentity({ subject })', to: 'asUser(t)', change: 'reshaped', section: ENDED_SESSIONS, note: 'in tests: a write, and every `member` and `admin` function, refuses an identity with no live session as `unauthenticated`; `asUser` from `nuxt-backend/test` makes the account and the session', scope: ['backend/**/*.ts', 'convex/**/*.ts', 'test/**/*.ts', 'tests/**/*.ts', 'vitest.config.ts'], match: '\\bwithIdentity\\(' },
]

/** Joining a workspace no longer opens it: only an accept page the app wrote itself has to ask for that. */
export const JOIN_RENAMES: readonly Rename[] = [
  { release: '0.8.0', kind: 'composable', from: 'acceptInvitation(id)', to: 'acceptInvitation(id, { activate: true })', change: 'reshaped', section: JOINED_WORKSPACE, note: 'only on a page of your own that should open the joined workspace: without `activate: true` the person stays in the one they were in', scope: ['app/**/*.{vue,ts}', '{app,error}.vue', 'components/**/*.vue', 'pages/**/*.vue', 'composables/**/*.ts', 'layouts/**/*.vue'], match: '\\bacceptInvitation\\((?![^)]*\\bactivate\\b)' },
]

/** The slug a workspace is stored under: only an app that lets a person type one has to read it back. */
export const SLUG_RENAMES: readonly Rename[] = [
  { release: '0.8.0', kind: 'composable', from: 'create({ name, slug })', to: 'create({ name, slug })', change: 'reshaped', section: WORKSPACE_SLUGS, note: 'only where a person types the slug: it is stored in lower case with hyphens, and one another workspace had before is refused as `invalid_input` on `slug`. Read `slug` from what the call returns', scope: ['app/**/*.{vue,ts}', '{app,error}.vue', 'components/**/*.vue', 'pages/**/*.vue', 'composables/**/*.ts', 'layouts/**/*.vue'], match: '\\b(?:create|update|checkSlug)\\(\\{[^}]*\\bslug\\b' },
]

/** The step `useReauthentication()` gained: only a dialog the app draws itself has to show it. */
export const REAUTHENTICATION_RENAMES: readonly Rename[] = [
  { release: '0.8.0', kind: 'composable', from: 'useReauthentication({ prompt: true })', to: 'useReauthentication({ prompt: true })', change: 'reshaped', section: CONFIRM_TWO_FACTOR, note: 'only in a dialog of your own: `step` can be `two-factor`, for an account with an authenticator app. Show a field for `twoFactorCode` there and call `verifyTwoFactor()`', scope: ['app/**/*.{vue,ts}', '{app,error}.vue', 'components/**/*.vue', 'pages/**/*.vue', 'composables/**/*.ts', 'layouts/**/*.vue'], match: '\\buseReauthentication\\(\\{[^}]*\\bprompt\\b' },
]
