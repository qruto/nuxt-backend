import { defineApp } from 'convex/server'
import { env, forwardEnv } from 'nuxt-backend/app'
import { v } from 'convex/values'
import backend from 'nuxt-backend/convex.config'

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

export default app
