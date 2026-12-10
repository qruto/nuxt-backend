// nuxt-backend: managed
import { defineApp } from 'convex/server'
import { env, forwardEnv } from 'nuxt-backend/app'
import backend from 'nuxt-backend/convex.config'
import persistentTextStreaming from '@convex-dev/persistent-text-streaming/convex.config'
import polar from '@convex-dev/polar/convex.config'
import rateLimiter from '@convex-dev/rate-limiter/convex.config'
import shardedCounter from '@convex-dev/sharded-counter/convex.config'
import workflow from '@convex-dev/workflow/convex.config'
import workpool from '@convex-dev/workpool/convex.config'

const app = defineApp({ env })

app.use(backend, { env: forwardEnv(app.env) })
app.use(rateLimiter)
app.use(workflow)
app.use(workpool)
app.use(persistentTextStreaming)
// Two mounts today's billing and quotas still read by name; both go before 0.7.0.
app.use(polar)
app.use(shardedCounter)

export default app
