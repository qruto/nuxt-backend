import { beforeAll, describe, expect, it, vi } from 'vitest'
import { readFunctionRows } from '../../scripts/packaged-api.mjs'
import { lockDifference, lockOf, type PackagedFunction, policyText } from '../../src/api-lock'
import manifest from '../../src/convex/api.manifest.json'
import { SENSITIVE_ACTIONS } from '../../src/convex/core/sensitive-actions'
import { OPT_IN_POLICIES, POLICIES, type Policy as ProbePolicy } from '../convex-component/authorization-policies'

// Every packaged function is built by one builder that takes a policy, the
// arguments and the return validator (src/convex/core/packaged.ts), and the
// manifest lists the policy beside the hashes. A domain on the builder has
// every function with both; the domains still on Convex's untyped builders
// are listed, and the list only shrinks.

interface Row { name: string, domain: string, kind: 'query' | 'mutation' | 'action', visibility: 'public' | 'internal', returns: string | null, policy: { access: string, sensitive?: true, recentSignIn?: true | number, permission?: string, feature?: string, entity?: string } | null }
const rows = manifest.functions as Row[]

/** The domains, every one of whose functions is on the package's builder. */
const ON_THE_BUILDER = ['access', 'account', 'admin', 'agents', 'ai', 'apiKeys', 'auth', 'billing', 'email', 'events', 'flags', 'limits', 'notifications', 'outgoing', 'permissions', 'presence', 'referrals', 'restored', 'storage', 'waitlist', 'webhooks']

describe('the package\'s functions on its builder', () => {
  it('lists every domain', () => {
    expect([...new Set(rows.map(row => row.domain))].sort()).toEqual(ON_THE_BUILDER)
  })

  it.each(ON_THE_BUILDER)('gives every function of %s a policy and a return validator', (domain) => {
    const missing = rows.filter(row => row.domain === domain && (row.policy === null || row.returns === null)).map(row => row.name)
    expect(missing).toEqual([])
  })

  it('registers an internal function exactly where its policy says internal', () => {
    for (const row of rows.filter(row => row.policy)) expect(row.visibility === 'internal', row.name).toBe(row.policy!.access === 'internal')
  })

  it('takes a recent sign-in only on a mutation or an action', () => {
    expect(rows.filter(row => row.kind === 'query' && row.policy?.recentSignIn !== undefined).map(row => row.name)).toEqual([])
  })
})

/**
 * The probe suite's words for the policy's: `authed` is `user`; `manage` is a
 * `member` policy that names a permission (`members:manage`), or a
 * `user` one acting for the billing entity (`entity: 'manage'`), and
 * billing's `member` is a `user` one reading it (`entity: 'read'`). An
 * impersonation it refuses is `sensitive`, except for an administrator's,
 * which always refuses one.
 */
function probeAccess(probe: ProbePolicy, policy: NonNullable<Row['policy']>): string {
  if (probe.access === 'authed') return 'user'
  if (probe.access === 'manage') return policy.permission ? 'member' : policy.entity === 'manage' ? 'user' : 'manage'
  if (probe.access === 'member' && policy.entity !== undefined) return policy.entity === 'read' ? 'user' : 'member'
  return probe.access
}

/**
 * Public functions whose handler refuses an administrator's visit on its own,
 * which a `public` policy cannot say: the contact form stores no message as
 * words the account never wrote.
 */
const REFUSES_VISITS_IN_HANDLER = new Set(['submitContactMessage'])

describe('the probe suite and the manifest', () => {
  const probes: Record<string, ProbePolicy> = { ...POLICIES, ...OPT_IN_POLICIES }
  const converted = rows.filter(row => row.policy && row.policy.access !== 'internal')

  it.each(converted.map(row => [row.name, row] as const))('agree on who may call %s', (name, row) => {
    const probe = probes[`backend:${name}`]
    expect(probe, `the probe suite has no policy for backend:${name}`).toBeDefined()
    const policy = row.policy!
    expect(policy.access).toBe(probeAccess(probe!, policy))
    // What the probes call an impersonation refused: an administrator's always, else a sensitive one's or one taking a recent sign-in.
    const refusesVisits = policy.access === 'admin' || policy.sensitive === true || policy.recentSignIn !== undefined || REFUSES_VISITS_IN_HANDLER.has(name)
    expect(refusesVisits, 'impersonation').toBe(probe!.impersonation === 'refused')
    expect(policy.recentSignIn !== undefined, 'recentSignIn').toBe(probe!.recentSignIn === true)
  })
})

/**
 * Who may call each packaged function, as its lock line reads the policy:
 * the access, then each guard. Written out by hand, so a policy weakened in
 * the source (`admin` to `user`, a `sensitive` dropped) fails here, read
 * from the code as it stands, before any build or generated file.
 */
const EXPECTED: Record<string, string> = {
  acceptSaveOffer: 'user+entity=manage+sensitive',
  admitEmails: 'admin+recentSignIn',
  admitWaitlist: 'admin+recentSignIn',
  appealDecision: 'public',
  approveConnection: 'user+recentSignIn',
  authConfig: 'public',
  cancelAccountDeletion: 'public',
  cancelAnnouncement: 'admin+recentSignIn',
  cancelGift: 'user+recentSignIn',
  cancelPlanChange: 'user+entity=manage+sensitive',
  cancelSubscription: 'user+entity=manage+sensitive',
  changeGiftRecipient: 'user+sensitive',
  changePlan: 'user+entity=manage+sensitive',
  checkInvite: 'public',
  chooseStorage: 'user+sensitive',
  claimGift: 'user+sensitive',
  claimReferral: 'user+sensitive',
  closeReports: 'internal',
  completeOnboarding: 'user+sensitive',
  confirmEmailTopic: 'public',
  createCheckout: 'user+entity=manage+sensitive',
  createGiftCheckout: 'user+sensitive',
  createInvite: 'admin+recentSignIn',
  createInviteLink: 'member+permission=members:manage+recentSignIn',
  createPortal: 'user+entity=manage+sensitive',
  createWorkspaceRole: 'member+permission=roles:manage+recentSignIn',
  decideAppeal: 'admin+recentSignIn',
  decideReport: 'admin+recentSignIn',
  declineConnection: 'user+sensitive',
  disconnectApp: 'user+sensitive',
  listConnectedApps: 'user',
  reviewConnection: 'user+sensitive',
  declineWaitlist: 'admin+recentSignIn',
  deleteWorkspaceRole: 'member+permission=roles:manage+sensitive',
  runDelivery: 'internal',
  dismissActivation: 'user+sensitive',
  dismissAnnouncement: 'user+sensitive',
  emailInvitations: 'internal',
  enableShareLink: 'user+sensitive',
  endAnnouncement: 'admin+recentSignIn',
  runErasure: 'internal',
  receiveNotice: 'internal',
  runHooks: 'internal',
  exportAccountData: 'user+sensitive',
  flagCrime: 'admin+recentSignIn',
  startUpload: 'user',
  finishUpload: 'user',
  getAdminAccess: 'admin',
  getAccessPhase: 'public',
  getAccountDeletion: 'user+sensitive',
  getAccountExport: 'user+sensitive',
  getActivation: 'user',
  getAdminBilling: 'admin',
  getAdminReferrals: 'admin',
  getAdminRevenue: 'admin',
  listAnnouncements: 'public',
  getAdminAnnouncements: 'admin',
  getAppeal: 'public',
  getAuthUser: 'user',
  getBilling: 'user+entity=read',
  getCancelFlow: 'user+entity=manage+sensitive',
  getConsentTerms: 'public',
  getConsents: 'user+sensitive',
  getAdminCosts: 'admin',
  getCredits: 'user+entity=read',
  getEmailLink: 'public',
  getEmailPreferences: 'user+sensitive',
  getEmailStatus: 'user',
  getFeatures: 'user+entity=read',
  getFileUrl: 'user',
  getFlags: 'public',
  getAdminFunnel: 'admin',
  getAdminInbox: 'admin',
  getInviteLink: 'member+permission=members:manage+sensitive',
  getInvoiceUrl: 'user+entity=manage',
  getMemberTicket: 'user+sensitive',
  getModerationStatement: 'user',
  getNotificationChannels: 'user+sensitive',
  getOnboarding: 'user',
  getPricing: 'public',
  getPushConfig: 'public',
  getRateLimit: 'user',
  ensureReferralCode: 'user+sensitive',
  getReferralPreview: 'public',
  getReferrals: 'user',
  getAdminReports: 'admin',
  getSandboxInbox: 'public',
  getShareLink: 'user',
  getSource: 'user',
  listAdminSuppressions: 'admin',
  getUnreadCount: 'user+sensitive',
  getAdminUser: 'admin',
  getAdminWaitlistCaps: 'admin',
  getAdminWaitlist: 'admin',
  getWaitlistQuestions: 'public',
  listAdminWebhooks: 'admin',
  getWithdrawal: 'user+entity=manage+sensitive',
  getWorkspaces: 'user',
  getAdminWorkspace: 'admin',
  grantConsent: 'user+sensitive',
  handOverCustomer: 'internal',
  issueMemberTicket: 'user+sensitive',
  joinWaitlist: 'public',
  joinWorkspace: 'user+sensitive',
  leaveRoom: 'public',
  leaveWaitlist: 'public',
  liftSuppression: 'admin+recentSignIn',
  listActivity: 'user',
  listAdminActivity: 'admin',
  listAdminFlags: 'admin',
  listGifts: 'user',
  listAdminModerationFlags: 'admin',
  listNotifications: 'user+sensitive',
  listOrders: 'user+entity=manage',
  listSessions: 'user',
  listSignInAlerts: 'user',
  listPermissions: 'member',
  listApiKeys: 'member+permission=api-keys:manage',
  createApiKey: 'member+permission=api-keys:manage+recentSignIn',
  replaceApiKey: 'member+permission=api-keys:manage+recentSignIn',
  updateApiKey: 'member+permission=api-keys:manage+recentSignIn',
  revokeApiKey: 'member+permission=api-keys:manage+sensitive',
  storeApiKey: 'internal',
  admitApiKey: 'internal',
  remindOfApiKey: 'internal',
  // Outgoing webhooks: an address is where a workspace's data goes, so who
  // manages them says which, in person. Taking one away waits for no sign-in.
  listWebhookEndpoints: 'member+permission=webhooks:manage',
  addWebhookEndpoint: 'member+permission=webhooks:manage+recentSignIn',
  updateWebhookEndpoint: 'member+permission=webhooks:manage+recentSignIn',
  replaceWebhookSecret: 'member+permission=webhooks:manage+recentSignIn',
  setWebhookPaused: 'member+permission=webhooks:manage+sensitive',
  removeWebhookEndpoint: 'member+permission=webhooks:manage+sensitive',
  testWebhookEndpoint: 'member+permission=webhooks:manage+sensitive',
  listWebhookDeliveries: 'member+permission=webhooks:manage',
  getWebhookDelivery: 'member+permission=webhooks:manage',
  replayWebhookDelivery: 'member+permission=webhooks:manage+sensitive',
  replayWebhookFailures: 'member+permission=webhooks:manage+sensitive',
  recordWebhookOff: 'internal',
  listUsageEvents: 'user+entity=read',
  listAdminUsers: 'admin',
  listWorkspaceActivity: 'member+permission=workspace:activity',
  listWorkspaceRoles: 'member',
  listAdminWorkspaces: 'admin',
  markNotificationsRead: 'user+sensitive',
  noteWaitlist: 'admin+recentSignIn',
  pauseSubscription: 'user+entity=manage+sensitive',
  planWaitlistWave: 'admin+recentSignIn',
  previewAnnouncement: 'admin+recentSignIn',
  previewEmails: 'internal',
  previewInviteLink: 'public',
  publishAnnouncement: 'admin+recentSignIn',
  recordSource: 'user+sensitive',
  recordTimeZone: 'user+sensitive',
  refundOrder: 'admin+recentSignIn',
  requestCancellation: 'public',
  replayWebhook: 'admin+recentSignIn',
  replyToInbox: 'admin+recentSignIn',
  reportContent: 'user+sensitive',
  rescheduleGift: 'user+sensitive',
  resendGift: 'user+sensitive',
  resolveReferral: 'admin+recentSignIn',
  resumeAfterRestore: 'internal',
  resumeSubscription: 'user+entity=manage+sensitive',
  resyncEntitlements: 'internal',
  revokeInvite: 'admin+recentSignIn',
  revokeInviteLink: 'member+permission=members:manage',
  revokeSession: 'user+sensitive',
  revokeShareLink: 'user',
  runBillingEffects: 'internal',
  runGiftSweep: 'internal',
  runReferralSweep: 'internal',
  sendAnnouncement: 'admin+recentSignIn',
  sendEmailPreview: 'internal',
  sendSequenceEmail: 'internal',
  sweepSequence: 'internal',
  sendNotice: 'public',
  setAccessPhase: 'admin+recentSignIn',
  setEmailTopic: 'user+sensitive',
  setFlag: 'admin+recentSignIn',
  setNotificationChannel: 'user+sensitive',
  setReferralSharing: 'user+sensitive',
  setUserRole: 'internal',
  startFreePlan: 'internal',
  submitContactMessage: 'public',
  subscribePush: 'user+sensitive',
  syncEmail: 'internal',
  syncEntitlements: 'user+entity=read',
  syncInbound: 'internal',
  transferWorkspace: 'member+permission=workspace:transfer+recentSignIn',
  uncancelSubscription: 'user+entity=manage+sensitive',
  unsubscribeAllTopics: 'user+sensitive',
  unsubscribeByLink: 'public',
  unsubscribePush: 'user+sensitive',
  updateProfile: 'user',
  updateWorkspaceRole: 'member+permission=roles:manage+recentSignIn',
  getWaitlistStatus: 'public',
  listRoomMembers: 'user+sensitive',
  sendHeartbeat: 'user+sensitive',
  withdraw: 'user+entity=manage+sensitive',
  withdrawConsent: 'user+sensitive',
}

describe('each packaged function\'s policy, read from the source', () => {
  let policies: Map<string, string>
  let spends: Map<string, string | null>
  beforeAll(async () => {
    vi.resetModules()
    const source = await readFunctionRows() as Array<Row & { spends?: string | null }>
    policies = new Map(source.filter(row => row.policy).map(row => [row.name, policyText(row.policy)]))
    spends = new Map(source.filter(row => row.policy).map(row => [row.name, row.spends ?? null]))
  }, 120_000)

  it('is the one this table holds, for every function on the builder', () => {
    expect(Object.fromEntries([...policies].sort(([a], [b]) => a < b ? -1 : 1))).toEqual(EXPECTED)
  })

  // Better Auth refuses an impersonated session's revoke on its own, so the
  // probes would pass with the policy's `sensitive` gone: the policy is held here.
  it('keeps revokeSession sensitive, whatever Better Auth checks after it', () => {
    expect(policies.get('revokeSession')).toBe('user+sensitive')
  })

  // A stolen session that drains `write` must not keep the person from
  // signing it out, withdrawing a consent or taking their data.
  it('spends no write on the account\'s defence and its ways out', () => {
    const waysOut = ['revokeSession', 'withdrawConsent', 'exportAccountData', 'unsubscribeAllTopics', 'unsubscribePush', 'revokeShareLink']
    for (const name of waysOut) expect(spends.get(name), name).toBeNull()
    expect(spends.get('updateProfile')).toBe('write')
  })

  it('spends what the sensitive-action table says, for every row of a function on the builder', () => {
    const rows = Object.entries(SENSITIVE_ACTIONS).filter(([key]) => !key.startsWith('/')).map(([key, row]) => [key.slice(key.indexOf(':') + 1), row] as const)
    const onTheBuilder = rows.filter(([name]) => spends.has(name))
    expect(onTheBuilder.length).toBeGreaterThan(5)
    for (const [name, row] of onTheBuilder) expect([row.limit?.caller].flat().includes('write') ? 'write' : null, name).toBe(spends.get(name))
  })
})

describe('the lock', () => {
  const fn = (policy: PackagedFunction['policy']): PackagedFunction => ({ name: 'listAdminUsers', domain: 'admin', kind: 'query', visibility: 'public', args: '0123456789abcdef', returns: 'fedcba9876543210', policy })

  it('writes the policy at the end of each line, `-` for none yet', () => {
    expect(lockOf([fn({ access: 'admin' })]).functions.listAdminUsers).toBe('query 0123456789abcdef fedcba9876543210 admin')
    expect(lockOf([fn(null)]).functions.listAdminUsers).toBe('query 0123456789abcdef fedcba9876543210 -')
  })

  it('reads each guard in one order, with a value where it is more than true', () => {
    expect(policyText({ access: 'member', recentSignIn: 30_000, permission: 'roles:manage', sensitive: true, feature: 'sso' })).toBe('member+permission=roles:manage+feature=sso+sensitive+recentSignIn=30000')
  })

  it('leaves out no guard a packaged function has', () => {
    for (const { name, policy } of rows.filter(row => row.policy)) {
      const { access, ...guards } = policy!
      expect(policyText(policy).split('+').map(guard => guard.split('=')[0]).sort(), name).toEqual([access, ...Object.keys(guards)].sort())
    }
  })

  it('shows a weakened access as a changed function, as a new argument is', () => {
    const held = lockOf([fn({ access: 'admin' })])
    expect(lockDifference(held, lockOf([fn({ access: 'user' })])).changed).toEqual(['listAdminUsers'])
    expect(lockDifference(lockOf([fn({ access: 'user', sensitive: true })]), lockOf([fn({ access: 'user' })])).changed).toEqual(['listAdminUsers'])
  })
})
