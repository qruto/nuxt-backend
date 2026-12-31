import type { Policy } from './types'

/** What the app's permissions deploy (index.ts, `POLICIES`). */
export const permissionsPolicies: Record<string, Policy> = {
  // The names and labels backend.ts declares, for whoever hands them out.
  'backend:listPermissions': { access: 'member' },
}
