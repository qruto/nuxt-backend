import type { LabelTree } from '../format.js'

/** The past-due notice of `<BackendNotices>`, for the billing managers while a renewal payment is retried. */
const PAST_DUE_LABELS = {
  // The banner's accessible name.
  label: 'Payment failed',
  message: 'Your last payment failed. Your plan keeps working while the payment is retried. Update the payment method to keep the plan.',
  action: 'Update payment method',
  opening: 'Opening…',
} satisfies LabelTree

export default PAST_DUE_LABELS
