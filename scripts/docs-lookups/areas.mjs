/**
 * The area tags: which area of the docs each thing the package ships belongs
 * to (registry.mjs AREAS: Start, a Build group, Develop's agents or Ship). A
 * landing's "What you get" (`::what-you-get{area}`) lists what carries
 * its tag, and the composables lookup groups by it. Findings take theirs from
 * their service and env names from their prefix; everything else is named
 * here, and a lookup throws on a name with no tag, so a new composable,
 * component, page, route or helper lands with one.
 */

import { AREAS } from './registry.mjs'

/** Composables and auto-imported helpers, by name. */
export const COMPOSABLE_AREAS = {
  useAuth: 'auth',
  useConnectionState: 'data',
  useBackendClient: 'data',
  useLoginFlow: 'auth',
  useReturnPath: 'auth',
  useEmailChange: 'auth',
  useWorkspace: 'auth',
  useWorkspaceInviteLink: 'auth',
  useWorkspaceRoles: 'auth',
  usePermissions: 'auth',
  useWorkspaceSettings: 'auth',
  useSearch: 'data',
  useShareLink: 'data',
  useUpload: 'data',
  useUploadQueue: 'data',
  useUploadField: 'data',
  preparePhoto: 'data',
  isPhotoFile: 'data',
  PhotoPrepError: 'data',
  useNotifications: 'email',
  useNotificationInbox: 'email',
  useEmailPreferences: 'email',
  useEmailLink: 'email',
  usePushSubscription: 'email',
  useInstallPrompt: 'email',
  useAnnouncements: 'email',
  useAdminAnnouncements: 'email',
  useBilling: 'billing',
  useFeatures: 'billing',
  useCredits: 'billing',
  usePricing: 'billing',
  usePricingTable: 'billing',
  useWorkspaceBilling: 'billing',
  useCampaign: 'billing',
  useOrders: 'billing',
  useUsage: 'billing',
  useGifts: 'billing',
  useGiftForm: 'billing',
  useGiftList: 'billing',
  useWithdrawal: 'billing',
  formatMoney: 'billing',
  useReferrals: 'billing',
  useReferralInvite: 'billing',
  useAdminReferrals: 'auth',
  usePasskeys: 'auth',
  useTwoFactor: 'auth',
  useRoomPresence: 'data',
  useSessions: 'auth',
  useApiKeys: 'data',
  useApiKeySettings: 'data',
  useWebhooks: 'data',
  useWebhookDeliveries: 'data',
  useWebhookSettings: 'data',
  useReauthentication: 'auth',
  useAuditLog: 'auth',
  useAccount: 'auth',
  useAccessPhase: 'auth',
  useInvite: 'auth',
  useMemberTicket: 'auth',
  useAdminAccess: 'auth',
  useWaitlist: 'auth',
  useConsents: 'auth',
  useAdminWaitlist: 'auth',
  useAdminDirectory: 'auth',
  useFlag: 'ship',
  useAdminFlags: 'ship',
  useRateLimit: 'ship',
  getBackendError: 'data',
  useBackendConfig: 'ui',
  useLabels: 'ui',
  usePagePath: 'ui',
  useEmailStatus: 'email',
  useContactForm: 'email',
  useReportForm: 'ship',
  useReportAppeal: 'ship',
  useSignInAlerts: 'auth',
  useAdminInbox: 'email',
  useOnboarding: 'auth',
  useActivation: 'auth',
  useAppShell: 'ui',
  useLegalProcessors: 'ship',
  useLegalStorage: 'ship',
  useLegalDetail: 'ship',
  useLegalVersion: 'ship',
  useLegalContactPoints: 'ship',
  useLegalModeration: 'ship',
  useGate: 'ui',
  useBackendNotices: 'ui',
  useAccessDenied: 'auth',
  useConnectionStatus: 'data',
  useBillingCheckoutLink: 'billing',
  useBillingPortalLink: 'billing',
  useUpgradePrompt: 'billing',
  useCancelFlow: 'billing',
  useWithdrawalButton: 'billing',
  useHowDidYouHear: 'auth',
  useProfileSettings: 'auth',
  useSecuritySettings: 'auth',
  useAdminUsers: 'auth',
  useAdminWorkspaces: 'auth',
  useAuthForm: 'auth',
  useReauthenticateDialog: 'auth',
  useConsentPrompt: 'auth',
  useOnboardingFlow: 'auth',
  useAccountData: 'auth',
  useAcceptInvitation: 'auth',
  useJoinWorkspace: 'auth',
  useConnectApp: 'auth',
  useConnectedApps: 'auth',
  useSandboxInbox: 'email',
  useWorkflowStatus: 'data',
  useAiStream: 'ai',
  useJob: 'ai',
  useAiLabel: 'ai',
  useChat: 'ai',
  useHumanCheck: 'auth',
}

/** The package's components, by name. */
export const COMPONENT_AREAS = {
  AuthForm: 'auth',
  Gate: 'ui',
  BackendNotices: 'ui',
  AcceptInvitation: 'auth',
  JoinWorkspace: 'auth',
  ConnectApp: 'auth',
  ConnectedApps: 'auth',
  WaitlistForm: 'auth',
  ConsentPrompt: 'auth',
  PricingTable: 'billing',
  BillingCheckoutLink: 'billing',
  BillingPortalLink: 'billing',
  BillingHistory: 'billing',
  UsageHistory: 'billing',
  UpgradePrompt: 'billing',
  CancelFlow: 'billing',
  WithdrawalButton: 'billing',
  GiftForm: 'billing',
  GiftList: 'billing',
  ReferralCard: 'billing',
  WorkspaceSettings: 'auth',
  ProfileSettings: 'auth',
  SecuritySettings: 'auth',
  ReauthenticateDialog: 'auth',
  AuditLog: 'auth',
  AccountData: 'auth',
  AdminUsers: 'auth',
  AdminWorkspaces: 'auth',
  AccessDenied: 'auth',
  ConnectionStatus: 'data',
  UploadField: 'data',
  ApiKeySettings: 'data',
  WebhookSettings: 'data',
  NotificationInbox: 'email',
  ContactForm: 'email',
  AppShell: 'ui',
  OnboardingFlow: 'auth',
  ActivationChecklist: 'auth',
  HowDidYouHear: 'auth',
  AiLabel: 'ai',
  LegalProcessors: 'ship',
  LegalStorage: 'ship',
  LegalDetail: 'ship',
  LegalVersion: 'ship',
  LegalContactPoints: 'ship',
  LegalModeration: 'ship',
}

/** The ready-made pages, by their `backend.pages` key. */
export const PAGE_AREAS = {
  acceptInvitation: 'auth',
  invite: 'auth',
  join: 'auth',
  connect: 'auth',
  connectedApps: 'auth',
  waitlist: 'auth',
  admin: 'auth',
  keepAccount: 'auth',
  unsubscribe: 'email',
  gifts: 'billing',
  cancel: 'billing',
  referral: 'billing',
  login: 'auth',
  pricing: 'billing',
  profile: 'auth',
  report: 'ai',
  security: 'auth',
  settings: 'auth',
  welcome: 'auth',
  privacy: 'ship',
  terms: 'ship',
  subprocessors: 'ship',
  accessibility: 'ship',
}

/** The Convex-side helpers by name. */
export const HELPER_AREAS = {
  defineBackend: 'start',
  defineAuthConfig: 'auth',
  defineActivation: 'auth',
  defineCatalog: 'billing',
}

/** The Nitro auto-imports the module adds, by name. */
export const SERVER_AREAS = {
  backendAuth: 'auth',
}

/** The routes the package mounts, by the area each belongs to; test/docs/docs-lookups.test.ts holds them to the routes tables. */
export const ROUTE_AREAS = {
  '/api/auth': 'auth',
  '/api/human-proof': 'auth',
  '/mcp': 'auth',
  '/oauth': 'auth',
  '/.well-known': 'auth',
  '/billing/events': 'billing',
  '/email/events': 'email',
  '/ai/stream': 'ai',
}

/** The area of a finding's group (src/diagnostics/findings/). */
export const FINDING_GROUP_AREAS = {
  deployment: 'ship',
  auth: 'auth',
  workspaces: 'auth',
  email: 'email',
  billing: 'billing',
  ai: 'ai',
  scaffold: 'start',
  protection: 'auth',
}

/** The area of an env name, by its prefix. */
export function envArea(name) {
  if (/^(?:AUTH_|SITE_URL$|PROTECTION_|NUXT_PUBLIC_BACKEND_CHALLENGE_)/.test(name)) return 'auth'
  if (name.startsWith('EMAIL_')) return 'email'
  if (name.startsWith('BILLING_')) return 'billing'
  return 'start'
}

/** A name's tag from one of the maps above; throws when it has none, or names no area. */
export function tagOf(map, name, what) {
  const area = map[name]
  if (!area) throw new Error(`${what} ${name} has no area tag: add it to scripts/docs-lookups/areas.mjs`)
  if (!Object.hasOwn(AREAS, area)) throw new Error(`${what} ${name} is tagged ${area}, which is no area (registry.mjs AREAS)`)
  return area
}

/** The keys of a tag map that name nothing the code has: each one a dead tag to drop. */
export const deadTags = (map, names) => Object.keys(map).filter(name => !names.includes(name))
