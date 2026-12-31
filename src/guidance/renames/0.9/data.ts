import type { Rename } from '../index'
import { UPLOAD_SENDER } from './sections'

/** The upload calls, which name the person who sends the file. */
export const UPLOAD_RENAMES: readonly Rename[] = [
  { release: '0.9.0', kind: 'composable', from: 'useUpload(api.backend.generateUploadUrl)', to: 'useUpload()', change: 'reshaped', section: UPLOAD_SENDER, note: 'its options come first, and `error` is a `BackendError`', scope: ['app/**/*.{vue,ts}', 'components/**/*.vue', 'pages/**/*.vue', 'composables/**/*.ts', 'layouts/**/*.vue'], match: '\\buseUpload\\(' },
  { release: '0.9.0', kind: 'composable', from: 'useUploadQueue(api.backend.generateUploadUrl)', to: 'useUploadQueue()', change: 'reshaped', section: UPLOAD_SENDER, note: 'its options come first; `isRefusal` is gone, as the item says `refused`; `onItemSuccess` is not waited for, so claim the file in `after`', scope: ['app/**/*.{vue,ts}', 'components/**/*.vue', 'pages/**/*.vue', 'composables/**/*.ts', 'layouts/**/*.vue'], match: '\\buseUploadQueue\\(' },
  { release: '0.9.0', kind: 'function', from: 'generateUploadUrl', to: 'startUpload and finishUpload', change: 'removed', section: UPLOAD_SENDER, note: '`useUpload()` and `<UploadField>` call both', scope: ['app/**/*.{vue,ts}', 'components/**/*.vue', 'pages/**/*.vue', 'composables/**/*.ts', 'layouts/**/*.vue', 'server/**/*.ts', 'shared/**/*.ts'], match: '\\bgenerateUploadUrl\\b' },
  { release: '0.9.0', kind: 'export', from: 'upload', to: 'asUser(t), then its upload()', change: 'removed', section: UPLOAD_SENDER, note: '`t.upload()` too: a test sends a file as a person', scope: ['backend/**/*.ts', 'convex/**/*.ts'], match: '\\b(?:t\\.)?upload\\(' },
]
