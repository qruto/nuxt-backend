import type { LabelTree } from '../format.js'

/**
 * `<BillingHistory>`: past charges and their invoice links. An empty `title`
 * renders no heading, for an app that writes its own.
 */
const HISTORY_LABELS = {
  title: 'Payments',
  invoice: 'Invoice',
  invoiceOpening: 'Opening the invoice…',
  invoiceFailed: 'Couldn\'t open the invoice. Try again.',
  // An order's status, as the billing provider names it; another one shows as it came.
  statuses: {
    pending: 'Pending',
    paid: 'Paid',
    refunded: 'Refunded',
    partially_refunded: 'Partly refunded',
    disputed: 'Disputed',
  },
  empty: 'No charges yet.',
  loading: 'Loading…',
  newer: 'Newer',
  older: 'Older',
  // What the pressed pager button says while its page loads.
  pageLoading: 'Loading the page…',
} satisfies LabelTree

export default HISTORY_LABELS
