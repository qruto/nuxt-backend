import type { Rename } from '../index'
import { DEVTOOLS_4 } from './sections'

/** The Nuxt DevTools the Backend tab needs from 0.8.0 on: it is registered the way version 4 asks for. */
export const DEVTOOLS_RENAMES: readonly Rename[] = [
  { release: '0.8.0', kind: 'dependency', from: '@nuxt/devtools@3', to: '@nuxt/devtools@4', change: 'reshaped', section: DEVTOOLS_4, note: 'DevTools 3 doesn\'t show the Backend tab: update the package in an app that lists it, or let Nuxt install version 4', scope: ['package.json'], match: '"@nuxt/devtools":\\s*"[\\^~]?3\\b' },
]
