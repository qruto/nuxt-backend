import type { Rename } from '../index'
import { SEQUENCE_RUNS } from './sections'

/** How long a sequence's run can be read: only an app that keeps a run's id has to know. */
export const SEQUENCE_RENAMES: readonly Rename[] = [
  { release: '0.8.0', kind: 'export', from: 'backend.email.defineSequence({ args, steps })', to: 'backend.email.defineSequence({ args, steps })', change: 'reshaped', section: SEQUENCE_RUNS, note: 'only where you read a run by its id later: a finished run is removed within a day, and an erased account\'s at once, so `backend.workflows.status` then throws. Remove the runs of a sequence you no longer send yourself', scope: ['backend/**/*.ts', 'convex/**/*.ts'], match: '\\bdefineSequence\\(' },
]
