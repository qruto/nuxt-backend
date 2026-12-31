import type { FunctionReference } from 'convex/server'
import type { ComputedRef } from 'vue'
import { useAction } from 'nuxt-convex-module/client'
import type { AdminInbox, InboxRow } from '../../../convex/email/inbound/index.js'
import { useAdminRead } from '../../core/utils/admin-read'
import type { BackendError } from '../../core/utils/backend-error'
import { missingFunction } from '../../core/utils/missing-function'
import { useBackendNamespace } from '../../core/utils/namespace'

export type { AdminInbox, InboxRow } from '../../../convex/email/inbound/index.js'

/** The functions the Inbox tab reads and calls. */
export interface InboxApiRefs {
  getAdminInbox?: FunctionReference<'query', 'public', Record<string, never>, AdminInbox>
  replyToInbox?: FunctionReference<'action', 'public', { kind: 'contact' | 'inbound', id: string, text: string }, null>
}

export interface UseAdminInboxOptions {
  /** Override the injected `api.backend`. */
  api?: InboxApiRefs
}

export interface UseAdminInboxReturn {
  /** The Inbox tab's data, live. `null` for a caller who is no administrator, `undefined` while it is read. */
  console: ComputedRef<AdminInbox | null | undefined>
  /** `true` while it is first read. */
  isLoading: ComputedRef<boolean>
  /** `true` once the first read has landed without an error, telling "nothing yet" from "nothing". */
  isReady: ComputedRef<boolean>
  /** `true` while a reply is sent. */
  isPending: ComputedRef<boolean>
  /** Why the last reply failed, else why the read failed (`forbidden` for a caller who is no administrator), else `null`. */
  error: ComputedRef<BackendError | null>
  /** Answer a row of the support inbox: it goes out from the support address and stays on the thread. Takes a recent sign-in. Rejects on failure. */
  reply: (row: Pick<InboxRow, 'id' | 'kind'>, text: string) => Promise<void>
}

/**
 * The admin console's Inbox tab, as data: the messages people sent, newest
 * first, and an administrator's replies. Messages come from the contact form
 * and by email (reply addresses, workspace addresses, the support inbox).
 * Replies go to the support inbox's threads, through `backend/backend.ts`. A
 * reply is an administrator's in person and takes a recent sign-in
 * (`useReauthentication().withReauthentication` asks for one).
 *
 * @experimental
 */
export function useAdminInbox(options: UseAdminInboxOptions = {}): UseAdminInboxReturn {
  const api = useBackendNamespace<InboxApiRefs>('email', 'useAdminInbox', options.api)
  const { data, state, run } = useAdminRead(api.getAdminInbox, () => ({}))
  const send = api.replyToInbox ? useAction(api.replyToInbox) : null

  return {
    console: data,
    ...state,
    reply: async (row, text) => {
      await run(async () => {
        if (!send) throw missingFunction('replyToInbox', 'useAdminInbox()')
        await send({ kind: row.kind === 'contact' ? 'contact' : 'inbound', id: row.id, text })
      })
    },
  }
}
