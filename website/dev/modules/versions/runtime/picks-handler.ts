import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { createError, defineEventHandler, getRequestHeader, readBody } from 'h3'
import { useRuntimeConfig } from '#imports'
import { fromOwnPage, notesRefusal } from '../../try-kit/runtime/notes'
import { cleanPicks } from './registry'

// Writes the picked versions to `.review/design-picks.json`. Guarded as the
// review notes are: a dev server only, and only from its own pages.
export default defineEventHandler(async (event) => {
  if (notesRefusal({ dev: import.meta.dev, nodeEnv: process.env.NODE_ENV })) throw createError({ statusCode: 404, statusMessage: 'Not Found' })
  const host = getRequestHeader(event, 'x-forwarded-host') ?? getRequestHeader(event, 'host')
  if (!fromOwnPage(getRequestHeader(event, 'origin'), host)) throw createError({ statusCode: 403, statusMessage: 'Picks come from this site\'s own pages.' })
  const { versions } = useRuntimeConfig() as unknown as { versions: { file: string } }
  mkdirSync(dirname(versions.file), { recursive: true })
  writeFileSync(versions.file, `${JSON.stringify(cleanPicks(await readBody(event).catch(() => null)), null, 2)}\n`)
  return { saved: true }
})
