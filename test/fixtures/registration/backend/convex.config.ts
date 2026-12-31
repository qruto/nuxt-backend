/* eslint-disable @typescript-eslint/ban-ts-comment */
// @ts-nocheck
// The managed file's mount, present so the scaffolder finds every default
// file in place. Never built or typechecked (no codegen here).
import { defineApp } from 'convex/server'
import { env, forwardEnv } from 'nuxt-backend/app'
import backend from 'nuxt-backend/convex.config'

const app = defineApp({ env })

app.use(backend, { env: forwardEnv(app.env) })

export default app
