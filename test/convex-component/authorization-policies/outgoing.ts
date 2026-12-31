import type { Policy } from './types'

/** What an app gets from `webhooks:` beyond the scaffold (index.ts, `OPT_IN_POLICIES`). */
export const outgoingOptInPolicies: Record<string, Policy> = {
  // webhooks/functions.ts: an address gets what happens in the workspace, so
  // whoever manages the webhooks says where one leads, in person with a
  // recent sign-in, and one of another workspace is nobody's. Turning one off
  // or removing it never waits for the sign-in: that is how a leak is stopped.
  'backend:listWebhookEndpoints': { access: 'manage' },
  'backend:addWebhookEndpoint': { access: 'manage', impersonation: 'refused', recentSignIn: true },
  'backend:updateWebhookEndpoint': { access: 'manage', owned: true, impersonation: 'refused', recentSignIn: true },
  'backend:replaceWebhookSecret': { access: 'manage', owned: true, impersonation: 'refused', recentSignIn: true },
  'backend:setWebhookPaused': { access: 'manage', owned: true, impersonation: 'refused' },
  'backend:removeWebhookEndpoint': {
    access: 'manage',
    impersonation: 'refused',
    byDesign: 'Removing an address of another workspace answers as removing one that is gone already does, and removes nothing (webhooks-page.test.ts).',
  },
  'backend:testWebhookEndpoint': { access: 'manage', owned: true, impersonation: 'refused' },
  'backend:listWebhookDeliveries': {
    access: 'manage',
    byDesign: 'The log of another workspace\'s address reads as empty, as one of an address that is gone does (outgoing-webhooks.test.ts).',
  },
  'backend:getWebhookDelivery': { access: 'manage', owned: true },
  'backend:replayWebhookDelivery': { access: 'manage', owned: true, impersonation: 'refused' },
  'backend:replayWebhookFailures': { access: 'manage', owned: true, impersonation: 'refused' },
}
