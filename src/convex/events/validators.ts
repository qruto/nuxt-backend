import { paginationResultValidator } from 'convex/server'
import { v } from 'convex/values'
import { vEventData } from '../email/notifications/rules.js'

// The shapes the activity trail's functions answer, shared by the component
// that reads the rows and the functions that hand them on.

/**
 * Who someone named is to the reader: `you`, the reader; `user`, another
 * account, by its name; `key`, an API key, and `agent`, an AI assistant,
 * by theirs; `administrator`, an administrator, unnamed to the
 * account they acted on; `app`, nobody signed in (a webhook, a job);
 * `erased`, an account since erased.
 */
export const vPartyKind = v.union(v.literal('you'), v.literal('user'), v.literal('key'), v.literal('agent'), v.literal('administrator'), v.literal('app'), v.literal('erased'))

/** Someone an entry names, as its reader may know them. */
const vParty = v.object({
  kind: vPartyKind,
  id: v.union(v.string(), v.null()),
  name: v.union(v.string(), v.null()),
})

/** One entry of a page of activity. */
const vAuditEntry = v.object({
  id: v.string(),
  type: v.string(),
  at: v.number(),
  actor: vParty,
  subject: v.union(vParty, v.null()),
  workspace: v.union(v.object({ id: v.string(), name: v.union(v.string(), v.null()) }), v.null()),
  impersonated: v.boolean(),
  targetId: v.union(v.string(), v.null()),
  data: vEventData,
})

/** A page of activity, newest first. */
export const vAuditPage = paginationResultValidator(vAuditEntry)

/** One task of the activation checklist, as its reader sees it. */
const vActivationTaskView = v.object({
  key: v.string(),
  label: v.string(),
  to: v.union(v.string(), v.null()),
  scope: v.union(v.literal('person'), v.literal('workspace')),
  done: v.boolean(),
  doneAt: v.union(v.number(), v.null()),
})

/** The activation checklist as its reader sees it. */
export const vActivationView = v.object({
  tasks: v.array(vActivationTaskView),
  done: v.number(),
  total: v.number(),
  progress: v.number(),
  isComplete: v.boolean(),
  isDismissed: v.boolean(),
  readOnly: v.boolean(),
})
