import type { Rename } from '../index'
import { OWN_RATE_LIMIT } from './sections'

/** `useRateLimit()` from 0.8.0 on: the package's own under the name an app could have from the base module. */
export const LIMITS_RENAMES: readonly Rename[] = [
  { release: '0.8.0', kind: 'composable', from: 'useRateLimit()', to: 'useRateLimit(\'sendMessage\')', change: 'reshaped', section: OWN_RATE_LIMIT, note: 'only in an app that lists @convex-dev/rate-limiter, which had nuxt-convex-module\'s: with a RateLimiter of your own, import that one from nuxt-convex-module/rate-limiter/client; the new one takes the name of a limit in `limits` of defineBackend', scope: ['app/**/*.{vue,ts}', '{app,error}.vue', 'components/**/*.vue', 'pages/**/*.vue', 'composables/**/*.ts', 'layouts/**/*.vue'], match: '\\buseRateLimit\\(' },
]
