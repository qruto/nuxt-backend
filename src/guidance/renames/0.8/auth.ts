import type { Rename } from '../index'
import { CONFIRM_TWO_FACTOR } from './sections'

/** The step `useReauthentication()` gained: only a dialog the app draws itself has to show it. */
export const REAUTHENTICATION_RENAMES: readonly Rename[] = [
  { release: '0.8.0', kind: 'composable', from: 'useReauthentication({ prompt: true })', to: 'useReauthentication({ prompt: true })', change: 'reshaped', section: CONFIRM_TWO_FACTOR, note: 'only in a dialog of your own: `step` can be `two-factor`, for an account with an authenticator app. Show a field for `twoFactorCode` there and call `verifyTwoFactor()`', scope: ['app/**/*.{vue,ts}', '{app,error}.vue', 'components/**/*.vue', 'pages/**/*.vue', 'composables/**/*.ts', 'layouts/**/*.vue'], match: '\\buseReauthentication\\(\\{[^}]*\\bprompt\\b' },
]
