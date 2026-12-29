---
# The homepage as agents read it (/raw/index.md, the head of /llms-full.txt):
# its title and description; the blocks get their text in
# website/shared/agent-markdown.ts. Search results and tabs read `seo`.
title: Nuxt backend
description: The all-in-one backend for client apps on Nuxt and Convex. Sign-in with codes and passkeys, workspaces, plans and credits, email and notifications, AI jobs, files and an admin console, from one package.
seo:
  title: Auth, billing, email and AI for Nuxt apps on Convex
  description: The all-in-one backend for client apps on Nuxt and Convex. Sign-in with codes and passkeys, workspaces, plans and credits, email and notifications, AI jobs, files and an admin console, from one package.
---

::home-hero
::

::home-features
::

::home-capabilities
::

::home-wiring
<!-- generated:wiring (pnpm docs:lookups, from templates/starter/backend/) -->

```ts [backend/backend.ts]
import { defineBackend } from 'nuxt-backend/server'
import { config } from './config.generated'

export * from 'nuxt-backend/api'

export const backend = defineBackend(config)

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
