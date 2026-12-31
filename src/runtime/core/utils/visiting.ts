import type { ComputedRef } from 'vue'
import { useBetterAuth } from 'nuxt-convex-module/better-auth/client'
import { afterHydration } from './hydrated'

/** Whether the session is an administrator acting as the account (Better Auth's impersonation). */
export function useVisiting(): ComputedRef<boolean> {
  const { session } = useBetterAuth()
  return afterHydration(() => Boolean((session?.value?.data?.session as { impersonatedBy?: unknown } | undefined)?.impersonatedBy), false)
}
