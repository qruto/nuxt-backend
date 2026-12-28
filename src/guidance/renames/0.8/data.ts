import type { Rename } from '../index'
import { RETENTION_TIME } from './sections'

/** What a retention rule accepts as its time from 0.8.0 on. */
export const RETENTION_RENAMES: readonly Rename[] = [
  { release: '0.8.0', kind: 'option', from: 'backend.retention.define({ index })', to: 'backend.retention.define({ index })', change: 'reshaped', section: RETENTION_TIME, note: 'only a rule whose index ends with a field that can hold `null`, a string or a `v.int64()`: make the field `v.number()` or `v.optional(v.number())`; `match` names every field before it', scope: ['backend/**/*.ts', 'convex/**/*.ts'], match: '\\bretention\\.define\\(' },
]
