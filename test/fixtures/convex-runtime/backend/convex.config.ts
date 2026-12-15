import agent from '@convex-dev/agent/convex.config'
import persistentTextStreaming from '@convex-dev/persistent-text-streaming/convex.config'
import presence from '@convex-dev/presence/convex.config'
import rag from '@convex-dev/rag/convex.config'
import rateLimiter from '@convex-dev/rate-limiter/convex.config'
import workflow from '@convex-dev/workflow/convex.config'
import workpool from '@convex-dev/workpool/convex.config'
import { defineApp } from 'convex/server'
import { env, forwardEnv } from 'nuxt-backend/app'
import backend from 'nuxt-backend/convex.config'

// The managed file's mounts, and the three optional peers beside them.
const app = defineApp({ env })

app.use(backend, { env: forwardEnv(app.env) })
app.use(rateLimiter)
app.use(workflow)
app.use(workpool)
app.use(persistentTextStreaming)
app.use(agent)
app.use(presence)
app.use(rag)

export default app
