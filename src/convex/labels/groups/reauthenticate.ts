import type { LabelTree } from '../format.js'

/**
 * `<ReauthenticateDialog>`: confirming it is the person, with a passkey or
 * a code to the account's own address (then the authenticator app's, for
 * an account with one), before a sensitive action.
 */
const REAUTHENTICATE_LABELS = {
  title: 'Confirm it\'s you',
  intro: 'This needs a recent sign-in. Confirm with your passkey or a code we email you.',
  passkey: 'Use your passkey',
  passkeyWaiting: 'Waiting for your passkey…',
  // Between the passkey button and the email-code button.
  divider: 'or',
  emailCode: 'Email me a code',
  sending: 'Sending the code…',
  sent: 'We sent a code to {email}.',
  code: 'Verification code',
  verify: 'Confirm',
  verifying: 'Confirming…',
  // The authenticator app's code, after the emailed one.
  twoFactorIntro: 'Enter the 6-digit code from your authenticator app.',
  twoFactorBackupIntro: 'Enter one of the backup codes you saved when you turned on the authenticator app. Each works once.',
  twoFactorCode: 'Authentication code',
  twoFactorBackupCode: 'Backup code',
  twoFactorUseBackup: 'Use a backup code instead',
  twoFactorUseApp: 'Use the authenticator app instead',
  back: 'Back',
  cancel: 'Cancel',
} satisfies LabelTree

export default REAUTHENTICATE_LABELS
