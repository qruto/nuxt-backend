import type { Rename } from '../index'
import { CHAT_LENGTH, JOB_ARGUMENTS } from './sections'

/** What 0.8.0 moved in AI without a new name: a chat's default length, which can cost more, and how much a job carries. */
export const AI_RENAMES: readonly Rename[] = [
  { release: '0.8.0', kind: 'option', from: 'maxOutputTokens', to: 'maxOutputTokens: 1000', change: 'reshaped', section: CHAT_LENGTH, note: 'the default of a chat that leaves it out is 4000, up from 1000: raise the chat\'s `cost.estimate`, or set 1000 to keep the old cap', scope: ['backend/**/*.ts', 'convex/**/*.ts'], match: '\\bai\\.chat\\(' },
  { release: '0.8.0', kind: 'function', from: 'jobs.enqueue()', to: 'jobs.enqueue() with at most 64 KiB of arguments', change: 'reshaped', section: JOB_ARGUMENTS, note: 'larger arguments are refused as `invalid_input` with reason `oversized`: save a long text or a file first, pass its id, and read it in a step', scope: ['backend/**/*.ts', 'convex/**/*.ts'], match: '\\bjobs\\.enqueue\\(' },
]
