import type { Policy } from './types'

/** What an app gets from `files:` beyond the scaffold (index.ts, `OPT_IN_POLICIES`). */
export const filesOptInPolicies: Record<string, Policy> = {
  // files.ts (setupStorage): uploads are a signed-in account's; a file's URL
  // and a row's share link answer only whoever `canShare` lets share the row.
  // An administrator's visit may upload and revoke a link as the person, as
  // support work, but never publish their row: turning a link on is theirs.
  'backend:startUpload': { access: 'authed' },
  'backend:finishUpload': { access: 'authed', owned: true },
  'backend:getFileUrl': { access: 'authed', owned: true },
  'backend:getShareLink': { access: 'authed', owned: true },
  'backend:enableShareLink': { access: 'authed', owned: true, impersonation: 'refused' },
  'backend:revokeShareLink': { access: 'authed', owned: true },
}
