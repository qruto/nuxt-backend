---
# The homepage as agents read it (/raw/index.md, the head of /llms-full.txt):
# its title and description; the blocks get their text in
# website/shared/agent-markdown.ts. Search results and tabs read `seo`.
title: Nuxt backend
description: The all-in-one backend for client apps on Nuxt and Convex — sign-in with codes and passkeys, workspaces, plans and credits, email and notifications, AI jobs, files and an admin console, from one package.
seo:
  title: Auth, billing, email and AI for Nuxt apps on Convex
  description: The all-in-one backend for client apps on Nuxt and Convex — sign-in with codes and passkeys, workspaces, plans and credits, email and notifications, AI jobs, files and an admin console, from one package.
---

::home-hero
::

::home-features
::

::home-capabilities
::

::home-wiring
<!-- generated:wiring (pnpm docs:lookups, from templates/starter/backend/backend.ts) -->

```ts [backend/backend.ts]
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
```

<!-- /generated:wiring -->
::

::home-console
::

::home-providers
::

::home-agents
::

::home-closing-cta
::
