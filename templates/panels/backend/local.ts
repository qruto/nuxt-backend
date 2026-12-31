import { stage } from 'nuxt-backend/app'

/**
 * Whether this deployment runs on your own machine, for development: it
 * serves from a loopback address, and `nuxt-backend dev` named it
 * `development`. Both must hold, as a self-hosted production serves from a
 * loopback address too. The sample data (sample.ts) and the prepared models
 * (sampleModels.ts) work there and nowhere else.
 */
export function isLocalDevelopment(cloudUrl: string | undefined): boolean {
  if (stage() !== 'development' || !cloudUrl) return false
  try {
    return ['127.0.0.1', 'localhost', '[::1]'].includes(new URL(cloudUrl).hostname)
  }
  catch {
    return false
  }
}
