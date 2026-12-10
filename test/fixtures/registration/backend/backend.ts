/* eslint-disable @typescript-eslint/ban-ts-comment */
// @ts-nocheck
// What the module reads: backend.ts turns billing on, so the registration
// test sees the billing pages and stylesheets. The 0.6 files beside it stay
// for the component tests that still run the package's setup* entry points.
// Never built or typechecked (no codegen here).
import { defineBackend } from 'nuxt-backend/server'
import { catalog } from './billing.generated'
import { config } from './config.generated'

export * from 'nuxt-backend/api'

export const backend = defineBackend({ ...config, billing: { catalog } })
