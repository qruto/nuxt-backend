import type { GenericActionCtx, GenericDataModel } from 'convex/server'
import { type AccountExportRefs, exportReader, readAccountData } from '../../src/convex/auth/account/export'

/** What runs a query: a convex-test client. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- a test's client types its own functions
interface Queries { query: (ref: any, args: any) => Promise<any> }

/**
 * Everything the component keeps of an account, read list by list as
 * `exportAccountData` reads it, with what was `cut`; `null` for an account that is gone.
 * `refs` is the component's functions: its own `api`, or
 * `components.backend` in an app's test.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- each test reads its own lists
export async function exportedAccount(t: Queries, refs: unknown, userId: string): Promise<Record<string, any> | null> {
  const ctx = { runQuery: ((ref: unknown, args: unknown) => t.query(ref, args)) as GenericActionCtx<GenericDataModel>['runQuery'] }
  const reader = exportReader()
  const read = await readAccountData(ctx, refs as AccountExportRefs, userId, reader)
  return read && { ...read.data, cut: reader.cut }
}
