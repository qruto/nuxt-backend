import type { LabelTree } from '../format.js'

/**
 * The `cancel` page: the cancellation German consumer law lets a person
 * send without signing in (§ 312k BGB). The law sets the words of the page's
 * title and of `send` ("jetzt kündigen") and what the form may ask, so a
 * rewording adds no question and no offer to stay. `copy` heads the text
 * file they can keep: it has to say that they pressed that button, and when.
 */
const CANCEL_PAGE_LABELS = {
  title: 'Cancel contracts here',
  kind: 'Type of cancellation',
  kinds: {
    ordinary: 'Ordinary cancellation',
    cause: 'Cancellation for cause',
  },
  reason: 'Your reason',
  name: 'Your name',
  email: 'Email address on your account',
  emailHint: 'We find your contract by it and send the confirmation there.',
  contract: 'Which contract?',
  contractHint: 'For example, the name of your plan.',
  end: 'When should it end?',
  earliest: 'As soon as possible',
  onDate: 'On a date',
  date: 'End date',
  send: 'Cancel now',
  sending: 'Canceling…',
  sent: 'We received your cancellation on {at}. We\'re emailing you a confirmation.',
  save: 'Save a copy',
  copy: 'Cancellation sent on {at} with the “{button}” button on {site}',
} satisfies LabelTree

export default CANCEL_PAGE_LABELS
