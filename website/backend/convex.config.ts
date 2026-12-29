import { defineApp } from 'convex/server'
import { env, forwardEnv } from 'nuxt-backend/app'
import backend from 'nuxt-backend/convex.config'
import presence from '@convex-dev/presence/convex.config'
import rateLimiter from '@convex-dev/rate-limiter/convex.config'
import workflow from '@convex-dev/workflow/convex.config'
import workpool from '@convex-dev/workpool/convex.config'
import shardedCounter from '@convex-dev/sharded-counter/convex.config'
import agent from '@convex-dev/agent/convex.config'
import rag from '@convex-dev/rag/convex.config'
import persistentTextStreaming from '@convex-dev/persistent-text-streaming/convex.config'

// Panels' own: the package's file without its managed line, and the presence
// component beside the package's (presence.ts, who else has a strip open).
// Convex finds components by the imports here, so each one is a direct
// import and one app.use.
const app = defineApp({ env })

app.use(backend, { env: forwardEnv(app.env) })
app.use(rateLimiter)
app.use(workflow)
app.use(workpool)
app.use(presence)
app.use(shardedCounter)
app.use(agent)
app.use(rag)
app.use(persistentTextStreaming)

export default app
