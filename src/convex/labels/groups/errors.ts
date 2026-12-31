import type { LabelTree } from '../format.js'

/**
 * What a person reads for each error code (`getBackendError(error).message`)
 * when the refusal carries no sentence of its own. Keyed by code;
 * `<code>_<reason>` is the sentence for one reason of a code, used over the
 * code's own.
 */
const ERROR_LABELS = {
  unauthenticated: 'Sign in to continue.',
  forbidden: 'You don\'t have access to this.',
  forbidden_banned: 'This account is banned.',
  // The same refusal of a sign-in, when the ban ends: the minute, in UTC.
  forbidden_banned_until: 'This account is banned until {date}.',
  forbidden_not_member: 'You\'re not a member of this workspace.',
  forbidden_permission: 'Your role in this workspace doesn\'t allow this. Ask its owner or an admin.',
  forbidden_not_billing_manager: 'Your role in this workspace doesn\'t include its billing. Ask its owner or an admin.',
  forbidden_beyond_own_role: 'You can give or take away only what your own role can do.',
  forbidden_impersonating: 'An administrator acting as this account can\'t do this.',
  forbidden_admin_target: 'You can\'t do this to an administrator\'s account.',
  // A sandbox deployment, and a preview with a public dev inbox: administrators use a passkey. The admin page shows it too.
  forbidden_passkey_only_admin: 'Here, administrators use a passkey. In your security settings, add a passkey and turn on passkey-only sign-in, then sign in again with the passkey.',
  forbidden_sign_in_refused: 'Sign-in is by invitation right now.',
  forbidden_too_many_attempts: 'Too many wrong codes. Ask for a new one.',
  forbidden_bot_check: 'We couldn\'t confirm you\'re a person. Try again.',
  forbidden_other_account: 'That sign-in belongs to another account. Confirm with this account\'s passkey or code.',
  forbidden_flag_off: 'This isn\'t available to you yet.',
  forbidden_passkey_required: 'Save a new passkey to finish signing in.',
  forbidden_invitation_refused: 'This invitation can\'t be sent.',
  forbidden_workspace_refused: 'You can\'t create another workspace.',
  forbidden_join_refused: 'You can\'t join this workspace with this link.',
  forbidden_workspace_full: 'This workspace has as many members as it can take.',
  forbidden_invite_links_off: 'Invite links are turned off here.',
  forbidden_ticket_required: 'Signing up needs an invite right now.',
  forbidden_consent_required: 'Accept the updated terms to continue.',
  forbidden_two_factor_required: 'Enter the code from your authenticator app to finish signing in.',
  forbidden_age_required: 'Tell us how old you are to continue.',
  forbidden_under_age: 'We can\'t create an account for you.',
  forbidden_email_unverified: 'Confirm your email address first: sign in with a code sent to it.',
  forbidden_sole_owner: 'You\'re the only owner of a workspace others belong to. Make another member an owner first.',
  forbidden_already_owned: 'You already own this. You paid for it once, and it doesn\'t end.',
  forbidden_paid_subscription: 'This workspace has a paid plan. Cancel it before you delete the workspace.',
  forbidden_cannot_share: 'You can\'t share this.',
  forbidden_api_key_limit: 'This workspace has as many API keys as it can. Turn one off first.',
  reauthentication_required: 'Confirm it\'s you to continue: this needs a recent sign-in.',
  no_workspace: 'Create or choose a workspace first.',
  not_found: 'That isn\'t here any more. Reload the page.',
  rate_limited: 'Too many requests. Try again in a moment.',
  // The same refusal when the wait is known.
  rate_limited_for: 'Too many requests. Try again in {count} second. | Too many requests. Try again in {count} seconds.',
  // The job queue's daily budget, spent: it resets with its window.
  rate_limited_job_budget: 'You\'ve reached today\'s limit. Resets in {count} minute. | You\'ve reached today\'s limit. Resets in {count} minutes.',
  insufficient_credits: 'Not enough credits. Top up to continue.',
  // The same refusal when both amounts are known.
  insufficient_credits_amounts: 'Not enough credits: {balance} left, {need} needed. Top up to continue.',
  feature_required: 'Your plan doesn\'t include this. Upgrade to use it.',
  quota_exceeded: 'Your plan\'s limit is reached. Upgrade for more.',
  invalid_input: 'That input isn\'t valid. Check it and try again.',
  // `invalid_input_<field>`: the sentence for one field, used over the code's own;
  // `invalid_input_<reason>` for one reason, used over both.
  invalid_input_email: 'Enter a valid email address.',
  invalid_input_recipientEmail: 'Enter a valid email address.',
  invalid_input_required: 'Fill in this field.',
  invalid_input_too_short: 'That message is too short. Write at least 10 characters.',
  invalid_input_too_long: 'That is too long. Keep a message to 2,000 characters and a name to 100.',
  invalid_input_sessionId: 'That session has already ended.',
  invalid_input_otp: 'That code isn\'t right. Check it, or ask for a new one.',
  invalid_input_otp_expired: 'That code has expired. Ask for a new one.',
  invalid_input_other_browser: 'This code works only in the browser where you asked for it.',
  invalid_input_inviteCode: 'That invite code doesn\'t work. Check it and try again.',
  invalid_input_age: 'Enter your age as a number.',
  invalid_input_invite_expired: 'That invite code has expired.',
  invalid_input_invite_used_up: 'That invite code has been used up.',
  invalid_input_invite_revoked: 'That invite code is no longer valid.',
  invalid_input_inviteLink: 'This invite link doesn\'t work. Ask for a new one.',
  invalid_input_link_expired: 'This invite link has expired. Ask for a new one.',
  invalid_input_link_used_up: 'Every place on this invite link is taken. Ask for a new one.',
  invalid_input_memberId: 'Choose another member of this workspace.',
  invalid_input_role_name: 'Give the role a name of up to 40 characters.',
  invalid_input_role_name_taken: 'Another role has that name.',
  invalid_input_too_many_roles: 'This workspace has as many roles as it can have.',
  invalid_input_role_in_use: 'Someone still has this role, or is invited with it. Give them another one first.',
  invalid_input_twoFactorCode: 'That code isn\'t right. Check your authenticator app and try again.',
  invalid_input_backup_code: 'That backup code isn\'t right, or it was used already.',
  invalid_input_two_factor_expired: 'That sign-in took too long. Start again with a new sign-in code.',
  invalid_input_recoveryCode: 'That recovery code isn\'t right, or it was used already.',
  invalid_input_passkeys: 'A passkey-only account needs a passkey. Add one, or allow sign-in codes again first.',
  invalid_input_slug: 'That name is taken. Try another one.',
  invalid_input_passkey: 'That passkey didn\'t work. If it\'s a security key, set a PIN on it and try again, or continue with an email code.',
  invalid_input_passkey_cancelled: 'The passkey prompt was closed. Try again, or continue with an email code.',
  invalid_input_no_password: 'This app signs in with codes and passkeys: there is no password to reset.',
  invalid_input_comment: 'That comment is too long. Keep it to 500 characters.',
  invalid_input_reason: 'Give a reason.',
  invalid_input_connect_expired: 'This request ran out. Go back to your assistant and connect it again.',
  invalid_input_digitalConsent: 'Tick the box first: your purchase starts at once, so we need your agreement to that.',
  invalid_input_goodFaith: 'Confirm that your report is accurate and made in good faith.',
  // A plan's lifecycle with nothing to act on: what the subscription already is.
  invalid_input_cancel_scheduled: 'This plan is already set to cancel at the end of its period.',
  invalid_input_no_cancel_scheduled: 'This plan isn\'t set to cancel, so there is nothing to undo.',
  invalid_input_trial_running: 'This plan can\'t be changed during its trial. Change it once the trial ends.',
  invalid_input_trial_ended: 'Your trial no longer covers this switch, so your plan hasn\'t changed. Check what it costs now, then switch again.',
  // A checkout's discount or code: the checkout did not open, and the next one goes without it.
  invalid_input_discount_refused: 'That discount can\'t be used: it ended, ran out or isn\'t for this purchase. You can still buy at the regular price.',
  invalid_input_discount_active: 'This plan can\'t be changed while a discount applies to it.',
  invalid_input_former_provider: 'Our previous payment provider still bills this plan. To cancel or change it, use the link in that provider\'s receipt email.',
  invalid_input_withdrawal_closed: 'No purchase is inside its withdrawal period any more, so there is nothing to withdraw from.',
  invalid_input_retired: 'That is no longer offered. Pick another one.',
  invalid_input_free_plan: 'The free plan stays until a paid plan replaces it. Choose a plan to upgrade.',
  invalid_input_currency: 'Prices aren\'t offered in that currency. Pick another one.',
  invalid_input_no_change_scheduled: 'No plan change is scheduled, so there is nothing to undo.',
  invalid_input_confirmation: 'Type your email address exactly as it is shown to confirm.',
  invalid_input_has_account: 'This address belongs to an account. Delete the account instead.',
  // An API key's form.
  invalid_input_api_key_name: 'Give the key a name of up to 60 characters.',
  invalid_input_api_key_permissions: 'Choose at least one thing the key may do.',
  invalid_input_api_key_days: 'Choose how long the key works.',
  invalid_input_api_key_credits: 'Enter a number of credits above zero, or leave it empty for no cap.',
  // A webhook: its address, what it hears, and one that is gone.
  invalid_input_url: 'Enter the whole address, such as https://example.com/page.',
  invalid_input_not_https: 'The address has to start with https://.',
  invalid_input_credentials: 'Leave the user name and the password out of the address.',
  invalid_input_port: 'That port can\'t be used. Leave it out, or use one from 1024 up.',
  invalid_input_private_host: 'That address can\'t be reached from the internet. Use a public one, by its name.',
  invalid_input_too_many_webhooks: 'This workspace has as many webhooks as it can. Remove one first.',
  invalid_input_events: 'Choose at least one event.',
  invalid_input_endpointId: 'That webhook is gone.',
  invalid_input_deliveryId: 'That is no longer kept, so it can\'t be sent again.',
  // A file storage refused: `invalid_input` on `file`, and why.
  invalid_input_file: 'That file can\'t be kept. Try another one.',
  // A job the queue refused: bigger than any budget, more input than a job carries, or content a model refused.
  invalid_input_over_budget: 'This is bigger than any plan allows in a day. Make it smaller.',
  invalid_input_oversized: 'This is too much at once. Shorten it and try again.',
  invalid_input_content_blocked: 'This content isn\'t allowed here. Try something else.',
  invalid_input_too_large: 'That file is too large. Pick a smaller one.',
  invalid_input_unsupported_type: 'That type of file isn\'t accepted. Pick another one.',
  invalid_input_upload_gone: 'That upload is gone. Upload the file again.',
  invalid_input_upload_claimed: 'That upload was already used. Upload the file again.',
  // A photo the browser could not open to prepare it (preparePhoto).
  invalid_input_unreadable: 'This photo won\'t open here. Try a JPEG or PNG.',
  // An appeal of a decision on reported content that the decision no longer takes.
  invalid_input_appeal_expired: 'This decision can no longer be appealed.',
  invalid_input_appealed_already: 'This decision was appealed already.',
  invalid_input_removed_copy: 'This file was removed from the app and can\'t be uploaded again.',
  not_ready: 'Nothing to show yet.',
  not_ready_no_customer: 'Nothing to show yet. This opens after your first purchase.',
  not_ready_no_catalog: 'Nothing to buy yet. This app has no plans or packs set up.',
  // A gift not paid for yet, or a plan change Stripe holds until its declined invoice is paid.
  not_ready_not_paid: 'This isn\'t paid for yet. Nothing changes until it is.',
  // A plan change made at once whose payment the bank declined: the plan stays as it was.
  not_ready_payment_declined: 'Your card was declined, so your plan hasn\'t changed. Update your card, then try again.',
  not_ready_not_synced: 'Nothing to show yet. No credits have reached this account. Open billing to refresh, or get a credit pack.',
  // A demo or staging app (BACKEND_ENVIRONMENT=sandbox) makes no model call without a daily AI spend limit.
  not_ready_no_budget: 'AI is turned off in this demo for now.',
  // A demo or staging app (BACKEND_ENVIRONMENT=sandbox) refuses what would reach a provider for real.
  not_ready_sandbox: 'This app is a demo, so this is turned off here.',
  // A preview, or a deployment whose BACKEND_ENVIRONMENT is unset or mistyped, refuses the same.
  not_ready_refund_pending: 'A refund of this order is on its way, so this request refunded nothing. Try again later.',
  not_ready_refund_pending_until: 'A refund of this order is on its way, so this request refunded nothing. Try again after {date}.',
  not_ready_connected_apps_full: 'You have as many connected apps as an account can. Disconnect one you no longer use, then try again.',
  not_ready_environment: 'This is turned off on this deployment.',
  not_ready_webhook_off: 'This webhook is off. Turn it on first.',
  // A provider's refusal may pass on a retry; the other reasons need the deployment fixed.
  unavailable: 'This isn\'t available right now. Try again shortly.',
  unavailable_not_configured: 'This isn\'t set up on this app yet.',
  unavailable_test_mode: 'This app is in test mode and only emails test addresses, so this address can\'t receive mail here.',
  unavailable_unconfigured: 'This app can\'t send email yet.',
  unavailable_suppressed: 'We can\'t send email to this address right now. Use another address, or contact us for help.',
  // A kill switch is on: `unavailable_<service>_paused`.
  unavailable_signups_paused: 'New sign-ups are paused for now. Try again later.',
  unavailable_checkout_paused: 'Purchases are paused for now. Try again later.',
  unavailable_not_launched: 'Plans open soon. Nothing can be bought yet.',
  unavailable_ai_paused: 'AI features are paused for now. Try again later.',
  // The merchant's balance at the payment provider doesn't cover an administrator's refund: it passes once there is money on it.
  unavailable_refund_balance_low: 'Your balance at the payment provider is too low for this refund, so nothing was refunded. Try again once new payments have settled there.',
  // The payment provider declines a refund for good (the payment is past its refund window, or refunded already): a retry changes nothing.
  unavailable_refund_refused: 'The payment provider declined this refund, so this request refunded nothing.',
  // The provider's API has no such call (`BILLING_PROVIDER` decides): a retry changes nothing.
  unavailable_provider_unsupported: 'The payment provider can\'t do this, so nothing changed.',
  // A job that failed: a model kept failing, the job went silent, or the app's code threw.
  unavailable_stalled: 'This job stopped responding. Your credits were refunded.',
  unavailable_job_failed: 'This job failed. Your credits were refunded.',
  // Never thrown: a composable's reading of a failure without a code (a crash, an app's own error).
  unavailable_unexpected: 'Something went wrong. Try again in a moment.',
  // A service down for a reason with no sentence of its own: `unavailable_<service>`, read after
  // `unavailable_<reason>` and before `unavailable`.
  unavailable_ai: 'AI features aren\'t available right now. Try again shortly.',
  unavailable_billing: 'Billing isn\'t available right now. Try again shortly.',
  unavailable_checkout: 'Purchases aren\'t available right now. Try again shortly.',
  unavailable_email: 'Email isn\'t available right now. Try again shortly.',
  unavailable_protection: 'The security check isn\'t available right now. Try again shortly.',
  unavailable_push: 'Notifications on this device aren\'t available right now. Try again shortly.',
  unavailable_referrals: 'Referrals aren\'t available right now. Try again shortly.',
  unavailable_signups: 'Sign-ups aren\'t available right now. Try again shortly.',
} satisfies LabelTree

export default ERROR_LABELS
