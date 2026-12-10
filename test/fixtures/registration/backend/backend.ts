/* eslint-disable @typescript-eslint/ban-ts-comment */
// @ts-nocheck
// The app the scaffold gives, on the one-file layout: the module reads it
// (backend.ts turns billing on, so the registration test sees the billing
// pages and stylesheets), and the component suites run it, each packaged
// function as `backend:<name>` (test/helpers/scaffold-backend.ts resolves its
// imports to the build). A suite that needs another option mocks
// config.generated.ts or billing.generated.ts beside it. Never built or
// typechecked here (no codegen).
import { defineBackend } from 'nuxt-backend/server'
import catalog from './billing.catalog'
import { products } from './billing.generated'
import { config } from './config.generated'

export * from 'nuxt-backend/api'

export const backend = defineBackend({ ...config, billing: { catalog, products } })
