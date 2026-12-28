import type { BillingContext } from './context.js'
import { createLedgerHistory } from './ledger-history.js'
import { createRefunds } from './refunds.js'

/** Orders, invoices, usage and refunds: the records the billing pipeline keeps, and the provider's invoice and refund. */
export function createHistory(context: BillingContext) {
  return { ...createLedgerHistory(context, context.adapter), ...createRefunds(context, context.adapter) }
}

export type BillingHistory = ReturnType<typeof createHistory>
