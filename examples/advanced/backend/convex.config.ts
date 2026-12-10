import { defineApp } from 'convex/server'
import { env, forwardEnv } from 'nuxt-backend/app'
import { v } from 'convex/values'
import backend from 'nuxt-backend/convex.config'
import persistentTextStreaming from '@convex-dev/persistent-text-streaming/convex.config'
import polar from '@convex-dev/polar/convex.config'
import rateLimiter from '@convex-dev/rate-limiter/convex.config'
import shardedCounter from '@convex-dev/sharded-counter/convex.config'
import workflow from '@convex-dev/workflow/convex.config'
import workpool from '@convex-dev/workpool/convex.config'

// The package's file without its managed line, so the file is this app's.
// Convex finds components by the imports here, so each one is a direct
// import and one app.use.
const app = defineApp({
  env: {
    ...env,
    // CUSTOMIZATION: an extra app-specific env var, validated on deploy like
    // the package's required set.
    APP_WEBHOOK_TAG: v.optional(v.string()),
  },
})

app.use(backend, { env: forwardEnv(app.env) })
app.use(rateLimiter)
app.use(workflow)
app.use(workpool)
app.use(persistentTextStreaming)
app.use(polar)
app.use(shardedCounter)

export default app
