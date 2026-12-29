import type { Rename } from '../index'
import { VISITOR_ADDRESS } from './sections'

/** The visitor's address on a server Nitro does not tell who connected, from 0.8.0 on: read only from a header the app names. */
export const SERVER_RENAMES: readonly Rename[] = [
  { release: '0.8.0', kind: 'env', from: 'x-forwarded-for', to: 'PROTECTION_CLIENT_IP_HEADER=x-forwarded-for', change: 'reshaped', section: VISITOR_ADDRESS, note: 'only for a server built with Nitro\'s `bun` or `deno-server` preset: name the header the proxy in front of it writes, or all visitors share one rate limit per address', scope: ['nuxt.config.ts', 'package.json', '**/Dockerfile'], match: '(?:preset:\\s*|NITRO_PRESET=)[\'"]?(?:bun|deno[-_]server)\\b' },
]
