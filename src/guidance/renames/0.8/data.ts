import type { Rename } from '../index'
import { EMPTY_START, RETENTION_TIME } from './sections'

/** What nuxt-convex-module 0.17.1 changed in a server-rendered read, and the range an app that lists the module needs. */
export const SERVER_READ_RENAMES: readonly Rename[] = [
  { release: '0.8.0', kind: 'composable', from: 'useAsyncQuery', to: 'useAsyncQuery', change: 'reshaped', section: EMPTY_START, note: 'only where its arguments change: `data` is `undefined` and `status` is `\'pending\'` until the new arguments have an answer, where it showed the first result again', scope: ['app/**/*.{vue,ts}', '{app,error}.vue', 'components/**/*.vue', 'pages/**/*.vue', 'composables/**/*.ts', 'layouts/**/*.vue'], match: '\\buseAsyncQuery\\(' },
  { release: '0.8.0', kind: 'dependency', from: 'nuxt-convex-module', to: '^0.17.1', change: 'reshaped', section: EMPTY_START, note: 'only an app that lists it itself: an older range can install a second copy', scope: ['package.json'], match: '"nuxt-convex-module"\\s*:' },
]

/** What a retention rule accepts as its time from 0.8.0 on. */
export const RETENTION_RENAMES: readonly Rename[] = [
  { release: '0.8.0', kind: 'option', from: 'backend.retention.define({ index })', to: 'backend.retention.define({ index })', change: 'reshaped', section: RETENTION_TIME, note: 'only a rule whose index ends with a field that can hold `null`, a string or a `v.int64()`: make the field `v.number()` or `v.optional(v.number())`; `match` names every field before it', scope: ['backend/**/*.ts', 'convex/**/*.ts'], match: '\\bretention\\.define\\(' },
]
