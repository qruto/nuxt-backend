// What a buyer in the EU agrees to before a one-time purchase starts within
// their 14 days to withdraw (Consumer Rights Directive, 2011/83/EU, as
// amended by 2019/2161 and 2023/2673).
//
// A plan is a service that runs from the payment on: `PLAN_CONSENT`. The
// rules are those of credits, below.
//
// Credits pay for a service, such as making images. The buyer keeps the
// right to withdraw until the service is fully performed (Art. 16(a)). They
// owe a share of the price for what was performed (Art. 14(3)) if they
// expressly asked for it to start at once and knew of the right (Art. 7(3),
// 8(8)), else nothing for it (Art. 14(4)(a)). Where it is in doubt whether a
// thing is a service or digital content, the rules for services apply
// (Directive 2019/2161, recital 30; CJEU C-641/19 and C-234/25), so this is
// what a pack asks by default: `DIGITAL_CONSENT`.
//
// Digital content (a comic issue, an e-book) that is delivered at once ends
// the right to withdraw (Art. 16(m)) if the buyer consented, acknowledged
// losing the right, and got a confirmation that records both (Art. 8(7)):
// `DIGITAL_CONTENT_CONSENT`.
//
// The app asks with an unticked checkbox beside the buy button and opens the
// checkout with `digitalConsent`. The server writes the proof into the
// checkout's metadata, so the provider keeps it with the sale and the paid
// order brings it into the backend's records, beside the billing entity it
// was given for. The `purchaseConfirmation` email the paid order sends is
// the confirmation. Not legal advice.

/**
 * The checkbox for a credit pack whose credits arrive at once: the buyer
 * keeps their 14 days for the credits they don't use. `text` is its label in
 * English, for you to translate with your own, and `version` names that
 * wording in the proof a checkout with `digitalConsent: true` keeps.
 *
 * @experimental
 */
export const DIGITAL_CONSENT = {
  text: 'I want my credits right away. I can withdraw within 14 days and get my money back for the credits I haven\'t used. I pay for the ones I use, and once I\'ve used them all I can no longer withdraw.',
  version: '2026-12-28',
} as const

/**
 * The checkbox for digital content delivered at once, such as an e-book: the
 * buyer loses the right to withdraw. For a checkout with
 * `digitalConsent: 'content'`; for credits that pay for a service, use
 * {@link DIGITAL_CONSENT}.
 *
 * @experimental
 */
export const DIGITAL_CONTENT_CONSENT = {
  text: 'I want access to start right away, and I understand that I lose my right to withdraw from this purchase once it starts.',
  version: '2026-11-24',
} as const

/**
 * The checkbox for a plan, which starts as soon as it is paid: the buyer
 * keeps their 14 days, and pays for what they used by then. For a plan's
 * checkout with `digitalConsent: true`. Without it, a buyer in the EU who
 * withdraws gets everything back.
 *
 * @experimental
 */
export const PLAN_CONSENT = {
  text: 'I want my plan to start as soon as I pay. If I change my mind within 14 days, I can withdraw and get my money back, minus a share for what I\'ve used.',
  version: '2026-12-29',
} as const

const CONSENTS = { credits: DIGITAL_CONSENT, content: DIGITAL_CONTENT_CONSENT, plan: PLAN_CONSENT }

/** What a buyer agreed to: the credits' wording, digital content's, or a plan's. */
export type DigitalConsent = keyof typeof CONSENTS

/** The metadata keys the proof travels under: the package's own, so a checkout's metadata may not set them. */
export const CONSENT_METADATA_KEYS = { at: 'digitalConsentAt', version: 'digitalConsentVersion' } as const

/**
 * The checkout metadata key the soft opt-in's box travels in: `'true'`
 * when the person ticked "Don't email me", `'false'` when the checkout
 * showed the box and they left it. Absent when no box was shown, and then
 * the paid order joins no topic.
 */
export const EMAIL_OPT_OUT_METADATA = 'emailOptOut'

/** What the buyer agreed to, and when, by the server's clock. */
export interface DigitalConsentProof {
  /** When the checkout they ticked it for opened, epoch ms. */
  at: number
  /** The wording: {@link DIGITAL_CONSENT}'s, {@link DIGITAL_CONTENT_CONSENT}'s or {@link PLAN_CONSENT}'s version then. */
  version: string
  /** Whether the purchase can no longer be withdrawn from: digital content's wording. */
  endsWithdrawal: boolean
}

/** What the checkout of a product says its buyer ticked: a plan has a wording of its own. An unticked box was refused already. */
export function consentGiven(kind: 'plan' | 'pack', digitalConsent: boolean | 'content' | undefined): DigitalConsent | undefined {
  if (!digitalConsent) return undefined
  if (kind === 'plan') return 'plan'
  return digitalConsent === 'content' ? 'content' : 'credits'
}

/** The version of the wording the buyer ticked. */
export const consentVersion = (consent: DigitalConsent): string => CONSENTS[consent].version

/** The proof of a consent given now, as checkout metadata. */
export function consentMetadata(now: number, consent: DigitalConsent = 'credits'): Record<string, string> {
  return { [CONSENT_METADATA_KEYS.at]: new Date(now).toISOString(), [CONSENT_METADATA_KEYS.version]: consentVersion(consent) }
}

/** The proof a paid order's metadata carries, or `null` for a checkout that recorded none. */
export function consentOfOrder(metadata: Readonly<Record<string, string>>): DigitalConsentProof | null {
  const at = Date.parse(metadata[CONSENT_METADATA_KEYS.at] ?? '')
  const version = metadata[CONSENT_METADATA_KEYS.version]
  return Number.isNaN(at) || !version ? null : { at, version, endsWithdrawal: version === DIGITAL_CONTENT_CONSENT.version }
}
