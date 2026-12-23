import { defineCatalog } from 'nuxt-backend/billing'
import { defineBackend } from 'nuxt-backend/server'
import { model } from './models'

// An app that uses each optional peer the package reaches, for the run on a
// local deployment (scripts/check-convex-runtime.mjs). AI needs the billing
// key beside it: nothing here is sold, and a person needs no workspace.
export const backend = defineBackend({
  billing: { catalog: defineCatalog({ meters: { credits: {} }, plans: {} }), products: {}, billTo: 'user' },
  ai: { model },
  presence: {},
})
