import { defineBackend } from 'nuxt-backend/server'
import { config } from './config.generated'

// Every function the package ships, deployed under this file's name: a page
// calls `api.backend.<name>`, and a terminal `npx convex run backend:<name>`.
export * from 'nuxt-backend/api'

// The whole backend, in one call. `config` carries the paths, the brand and
// the labels from nuxt.config and app.config. Add a key to turn a domain on
// or to change one: `billing`, `ai`, `access`, `flags`, `limits`, `hooks`.
// https://nuxt-backend.dev/docs/reference/configuration/project-files
export const backend = defineBackend(config)

// The builders of your own functions, each named for who may call what it
// builds: a signed-in person, a member of the active workspace, an admin.
export const { user, member, admin } = backend.functions
