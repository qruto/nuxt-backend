/* eslint-disable */
/**
 * Generated `api` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type * as access from "../access.js";
import type * as account from "../account.js";
import type * as adapter from "../adapter.js";
import type * as addresses from "../addresses.js";
import type * as agents from "../agents.js";
import type * as ai from "../ai.js";
import type * as alerts from "../alerts.js";
import type * as announcements from "../announcements.js";
import type * as apiKeys from "../apiKeys.js";
import type * as audit from "../audit.js";
import type * as billing from "../billing.js";
import type * as bucket from "../bucket.js";
import type * as cancellations from "../cancellations.js";
import type * as consents from "../consents.js";
import type * as costs from "../costs.js";
import type * as crons from "../crons.js";
import type * as devices from "../devices.js";
import type * as directory from "../directory.js";
import type * as email from "../email.js";
import type * as erasures from "../erasures.js";
import type * as exports from "../exports.js";
import type * as flags from "../flags.js";
import type * as forward from "../forward.js";
import type * as funnel from "../funnel.js";
import type * as gifts from "../gifts.js";
import type * as inbound from "../inbound.js";
import type * as jobs from "../jobs.js";
import type * as ledger from "../ledger.js";
import type * as lifecycle from "../lifecycle.js";
import type * as lifecycleActivity from "../lifecycleActivity.js";
import type * as maintenance from "../maintenance.js";
import type * as moderation from "../moderation.js";
import type * as monitoring from "../monitoring.js";
import type * as notifications from "../notifications.js";
import type * as onboarding from "../onboarding.js";
import type * as outgoing from "../outgoing.js";
import type * as packs from "../packs.js";
import type * as parties from "../parties.js";
import type * as people from "../people.js";
import type * as pipeline from "../pipeline.js";
import type * as planStarts from "../planStarts.js";
import type * as posture from "../posture.js";
import type * as preferences from "../preferences.js";
import type * as providerPool from "../providerPool.js";
import type * as push from "../push.js";
import type * as quotas from "../quotas.js";
import type * as rateLimiter_lib from "../rateLimiter/lib.js";
import type * as records from "../records.js";
import type * as referrals from "../referrals.js";
import type * as reports from "../reports.js";
import type * as restored from "../restored.js";
import type * as roles from "../roles.js";
import type * as signingKeys from "../signingKeys.js";
import type * as slugs from "../slugs.js";
import type * as storage from "../storage.js";
import type * as subscriptions from "../subscriptions.js";
import type * as suppressions from "../suppressions.js";
import type * as trail from "../trail.js";
import type * as usage from "../usage.js";
import type * as waitlist from "../waitlist.js";
import type * as wake from "../wake.js";
import type * as webhooks from "../webhooks.js";
import type * as workflow_event from "../workflow/event.js";
import type * as workflow_journal from "../workflow/journal.js";
import type * as workflow_workflow from "../workflow/workflow.js";
import type * as workspaces from "../workspaces.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";
import { anyApi, componentsGeneric } from "convex/server";

const fullApi: ApiFromModules<{
  access: typeof access;
  account: typeof account;
  adapter: typeof adapter;
  addresses: typeof addresses;
  agents: typeof agents;
  ai: typeof ai;
  alerts: typeof alerts;
  announcements: typeof announcements;
  apiKeys: typeof apiKeys;
  audit: typeof audit;
  billing: typeof billing;
  bucket: typeof bucket;
  cancellations: typeof cancellations;
  consents: typeof consents;
  costs: typeof costs;
  crons: typeof crons;
  devices: typeof devices;
  directory: typeof directory;
  email: typeof email;
  erasures: typeof erasures;
  exports: typeof exports;
  flags: typeof flags;
  forward: typeof forward;
  funnel: typeof funnel;
  gifts: typeof gifts;
  inbound: typeof inbound;
  jobs: typeof jobs;
  ledger: typeof ledger;
  lifecycle: typeof lifecycle;
  lifecycleActivity: typeof lifecycleActivity;
  maintenance: typeof maintenance;
  moderation: typeof moderation;
  monitoring: typeof monitoring;
  notifications: typeof notifications;
  onboarding: typeof onboarding;
  outgoing: typeof outgoing;
  packs: typeof packs;
  parties: typeof parties;
  people: typeof people;
  pipeline: typeof pipeline;
  planStarts: typeof planStarts;
  posture: typeof posture;
  preferences: typeof preferences;
  providerPool: typeof providerPool;
  push: typeof push;
  quotas: typeof quotas;
  "rateLimiter/lib": typeof rateLimiter_lib;
  records: typeof records;
  referrals: typeof referrals;
  reports: typeof reports;
  restored: typeof restored;
  roles: typeof roles;
  signingKeys: typeof signingKeys;
  slugs: typeof slugs;
  storage: typeof storage;
  subscriptions: typeof subscriptions;
  suppressions: typeof suppressions;
  trail: typeof trail;
  usage: typeof usage;
  waitlist: typeof waitlist;
  wake: typeof wake;
  webhooks: typeof webhooks;
  "workflow/event": typeof workflow_event;
  "workflow/journal": typeof workflow_journal;
  "workflow/workflow": typeof workflow_workflow;
  workspaces: typeof workspaces;
}> = anyApi as any;

/**
 * A utility for referencing Convex functions in your app's public API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = api.myModule.myFunction;
 * ```
 */
export const api: FilterApi<
  typeof fullApi,
  FunctionReference<any, "public">
> = anyApi as any;

/**
 * A utility for referencing Convex functions in your app's internal API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = internal.myModule.myFunction;
 * ```
 */
export const internal: FilterApi<
  typeof fullApi,
  FunctionReference<any, "internal">
> = anyApi as any;

export const components = componentsGeneric() as unknown as {
  resend: import("@convex-dev/resend/_generated/component.js").ComponentApi<"resend">;
  waitlistRank: import("@convex-dev/aggregate/_generated/component.js").ComponentApi<"waitlistRank">;
  waitlistMirror: import("@convex-dev/workpool/_generated/component.js").ComponentApi<"waitlistMirror">;
  funnelCounts: import("@convex-dev/aggregate/_generated/component.js").ComponentApi<"funnelCounts">;
  rateLimiter: import("@convex-dev/rate-limiter/_generated/component.js").ComponentApi<"rateLimiter">;
  workflow: import("@convex-dev/workflow/_generated/component.js").ComponentApi<"workflow">;
  planStarts: import("@convex-dev/workpool/_generated/component.js").ComponentApi<"planStarts">;
  outgoingPool: import("@convex-dev/workpool/_generated/component.js").ComponentApi<"outgoingPool">;
};
