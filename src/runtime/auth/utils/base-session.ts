// The base module's session by itself, for an `import()`: its whole client
// module as the target of one brings the auth client along, into a chunk
// every page loads.
export { useBetterAuth } from 'nuxt-convex-module/better-auth/client'
