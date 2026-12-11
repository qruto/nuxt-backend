import type { Rename } from '../index'
import { SITE_URL_VARIABLE } from './sections'

/** 0.7.0's renames of the environment: variable names and what each one sets. */
export const ENV_RENAMES: readonly Rename[] = [
  { release: '0.7.0', kind: 'env', from: 'NUXT_PUBLIC_CONVEX_SITE_URL', to: 'NUXT_PUBLIC_BACKEND_SITE_URL', change: 'renamed', section: SITE_URL_VARIABLE, note: 'the module passes it to the base module as `siteUrl`', scope: ['.env', '.env.*', 'vercel.json', '.github/workflows/*.yml'], match: '\\bNUXT_PUBLIC_CONVEX_SITE_URL\\b', auto: true },
]

/** The draft of 0.7.0's env renames, ahead of the code: see {@link DRAFT_RENAMES}. */
export const ENV_DRAFT: readonly Rename[] = []
