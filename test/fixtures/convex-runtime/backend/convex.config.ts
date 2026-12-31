import agent from '@convex-dev/agent/convex.config'
import presence from '@convex-dev/presence/convex.config'
import rag from '@convex-dev/rag/convex.config'
import { defineApp } from 'convex/server'
import { env, forwardEnv } from 'nuxt-backend/app'
import backend from 'nuxt-backend/convex.config'

// The managed file's mount, and the three optional peers beside it.
const app = defineApp({ env })

app.use(backend, { env: forwardEnv(app.env) })
app.use(agent)
app.use(presence)
app.use(rag)

export default app
