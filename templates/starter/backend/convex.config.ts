// nuxt-backend: managed 832f870c3c16
import { defineApp } from 'convex/server'
import { env, forwardEnv } from 'nuxt-backend/app'
import backend from 'nuxt-backend/convex.config'

// The package keeps this file. To mount a component of your own, delete the
// first line and the file is yours. Convex finds components by the imports
// here, so each one is a direct import and one app.use.
const app = defineApp({ env })

app.use(backend, { env: forwardEnv(app.env) })

export default app
