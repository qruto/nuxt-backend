// The EU consent that lets digital content (a comic issue, an e-book, a
// credit pack) be delivered at once without a 14-day withdrawal window. Under
// the Consumer Rights Directive (2011/83/EU, as amended by 2019/2161), the
// right of withdrawal ends when delivery starts only if the buyer
//
//  1. gave prior express consent to delivery starting within the window,
//  2. acknowledged that they lose the right of withdrawal by it, and
//  3. got a confirmation of the contract on a durable medium that records
//     both (Art. 16(m) with Art. 8(7)).
//
// Without all three the buyer may withdraw within 14 days and owes nothing
// for what they already read (Art. 14(4)(b)). The app asks for (1) and (2)
// with an unticked checkbox beside the buy button and opens the checkout with
// `digitalConsent: true`. The server writes the proof into the checkout's
// metadata, so the provider keeps it with the sale and the paid order brings
// it into the backend's records, beside the billing entity it was given for.
// (3) is the `purchaseConfirmation` email the paid order sends. Not legal
// advice.

/**
 * The checkbox for digital content delivered at once: `text` is its label in
 * English, for you to translate with your own, and `version` names that
 * wording in the proof a checkout with `digitalConsent: true` keeps.
 *
 * @experimental
 */
export const DIGITAL_CONSENT = {
  text: 'I want access to start right away, and I understand that I lose my right to withdraw from this purchase once it starts.',
  version: '2026-11-24',
} as const

/** The metadata keys the proof travels under: the package's own, so a checkout's metadata may not set them. */
export const CONSENT_METADATA_KEYS = { at: 'digitalConsentAt', version: 'digitalConsentVersion' } as const

/** What the buyer agreed to, and when, by the server's clock. */
export interface DigitalConsentProof {
  /** When the checkout they ticked it for opened, epoch ms. */
  at: number
  /** The wording: {@link DIGITAL_CONSENT}'s version then. */
  version: string
}

/** The proof of a consent given now, as checkout metadata. */
export function consentMetadata(now: number): Record<string, string> {
  return { [CONSENT_METADATA_KEYS.at]: new Date(now).toISOString(), [CONSENT_METADATA_KEYS.version]: DIGITAL_CONSENT.version }
}

/** The proof a paid order's metadata carries, or `null` for a checkout that recorded none. */
export function consentOfOrder(metadata: Readonly<Record<string, string>>): DigitalConsentProof | null {
  const at = Date.parse(metadata[CONSENT_METADATA_KEYS.at] ?? '')
  const version = metadata[CONSENT_METADATA_KEYS.version]
  return Number.isNaN(at) || !version ? null : { at, version }
}
