import { components } from '../_generated/api.js'
import { forwardMutation, forwardQuery } from '../forward.js'

// What `RateLimiter` (@convex-dev/rate-limiter) calls on its component.

const { lib } = components.rateLimiter

export const checkRateLimit = forwardQuery(lib.checkRateLimit)
export const creditRateLimit = forwardMutation(lib.creditRateLimit)
export const enqueueUpdates = forwardMutation(lib.enqueueUpdates)
export const getValue = forwardQuery(lib.getValue)
export const rateLimit = forwardMutation(lib.rateLimit)
export const resetRateLimit = forwardMutation(lib.resetRateLimit)
