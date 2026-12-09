import type { Rename } from '../index'
import { CONVEX_FLOOR } from './sections'

/** 0.7.0's renames of the app's configuration: module options, `nuxt.config`, `convex.json` and dependency ranges. */
export const CONFIG_RENAMES: readonly Rename[] = [
  { release: '0.7.0', from: '>=1.46.0 <2', to: '>=1.49.0 <2', change: 'reshaped', section: CONVEX_FLOOR, note: 'the `convex` peer range: the bundled workpool component 0.5 and `convex-helpers` 0.1.137 need Convex 1.49, so move the app to `convex` 1.49 or later' },
]
