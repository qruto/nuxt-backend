import { defineApp } from 'convex/server'
import { env, forwardEnv } from 'nuxt-backend/app'
import backend from 'nuxt-backend/convex.config'
import agent from '@convex-dev/agent/convex.config'
import presence from '@convex-dev/presence/convex.config'
import rag from '@convex-dev/rag/convex.config'
import rateLimiter from '@convex-dev/rate-limiter/convex.config'
import shardedCounter from '@convex-dev/sharded-counter/convex.config'
import workflow from '@convex-dev/workflow/convex.config'
import workpool from '@convex-dev/workpool/convex.config'

// Panels' own: the package's file without its managed line, and four
// components beside the package's: presence (presence.ts, who else has a
// strip open), and the writers' room's agent (helper.ts), RAG (library.ts)
// and sharded counter (votes.ts).
// Convex finds components by the imports here, so each one is a direct
// import and one app.use.
const app = defineApp({ env })

app.use(backend, { env: forwardEnv(app.env) })
app.use(rateLimiter)
app.use(workflow)
app.use(workpool)
app.use(presence)
app.use(agent)
app.use(rag)
app.use(shardedCounter)

export default app
