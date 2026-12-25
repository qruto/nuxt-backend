import type { Rename } from '../index'
import { CHAT_LENGTH } from './sections'

/** The AI default 0.8.0 moved: no name changes, but a chat that names none can cost more. */
export const AI_RENAMES: readonly Rename[] = [
  { release: '0.8.0', kind: 'option', from: 'maxOutputTokens', to: 'maxOutputTokens: 1000', change: 'reshaped', section: CHAT_LENGTH, note: 'the default of a chat that leaves it out is 4000, up from 1000: raise the chat\'s `cost.estimate`, or set 1000 to keep the old cap', scope: ['backend/**/*.ts', 'convex/**/*.ts'], match: '\\bai\\.chat\\(' },
]
