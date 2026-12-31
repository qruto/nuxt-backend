import type { LabelTree } from '../format.js'

/**
 * `<WithdrawalButton>`: the EU withdrawal function of Art. 11a,
 * labelled as the law asks, with its confirm step. `{plan}` is the name of
 * the plan or the credit pack, `{date}` a date in the reader's words,
 * `{at}` a date and time.
 */
const WITHDRAWAL_LABELS = {
  button: 'Withdraw from contract here',
  period: 'You can withdraw from {plan} until {date}.',
  // With several purchases inside their period: said before the button, then the choice in the confirm step.
  periods: 'You can still withdraw from {count} purchases.',
  choose: 'Which purchase?',
  choice: '{plan}, until {date}',
  confirmTitle: 'Withdraw from your {plan} purchase?',
  confirmText: 'Your plan ends now. We email you a receipt, and refund what is due.',
  // Of a credit pack: what is left of it, and what goes back.
  confirmPack: 'You haven\'t used {unused} of {total} credits. They leave your balance now, and {amount} goes back to your original payment method. We email you a receipt.',
  confirmPackOpen: 'Your unused credits leave your balance now. We email you a receipt, and refund what is due within 14 days.',
  // Of a pack that sold a feature or a plan for good: it ends, and the whole price goes back.
  confirmLifetime: 'What you bought ends now, and {amount} goes back to your original payment method. We email you a receipt.',
  confirmLifetimeOpen: 'What you bought ends now. We email you a receipt, and refund what is due within 14 days.',
  confirm: 'Confirm withdrawal',
  confirming: 'Withdrawing…',
  back: 'Go back',
  done: 'We received your withdrawal on {at}. A receipt is on its way to your email.',
  failed: 'The withdrawal didn\'t go through. Try again.',
} satisfies LabelTree

export default WITHDRAWAL_LABELS
