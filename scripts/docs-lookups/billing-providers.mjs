/** The one provider matrix of the docs: what each billing provider can do, in plain words, read from `BILLING_CAPABILITIES`. */
import { BILLING_CAPABILITIES } from '../../src/convex/billing/providers/capabilities.ts'
import { code, table } from './markdown.mjs'

/** The providers in the order the docs list them, as a header names each. */
const PROVIDERS = { polar: 'Polar', stripe: 'Stripe', dodo: 'Dodo', creem: 'Creem' }

const YES_NO = { true: 'Yes', false: 'No' }

/**
 * Each capability's row: what it means to the reader, and what each value
 * says. A value or a capability without words here fails the render, so a
 * new one is never published as a bare token.
 */
const WORDS = {
  trials: { says: 'Trials', values: YES_NO },
  pause: { says: 'Pause a plan', values: { 'until-date': 'Until a date', 'until-resumed': 'Until resumed', 'none': 'No' } },
  trialChanges: { says: 'Change a plan during its trial', values: YES_NO },
  scheduledChanges: { says: 'Who keeps a plan change that waits for the period to end', values: { true: 'The provider', false: 'Your backend' } },
  refunds: { says: 'Refund from your app', values: { partial: 'All or a part', full: 'All of it', none: 'No' } },
  invoices: { says: 'Open an invoice from your app', values: { link: 'Yes', pdf: 'Yes', none: 'No, sent by email' } },
  discounts: { says: 'Discounts', values: { catalog: 'From your catalog, and codes', codes: 'Codes made in its dashboard', none: 'No' } },
  currencies: { says: 'Several currencies', values: YES_NO },
  gifts: { says: 'Gifts', values: YES_NO },
  meters: { says: 'Bill usage past the credits', values: YES_NO },
  catalog: { says: 'Products made by `billing sync`', values: YES_NO },
  features: { says: 'Features listed in its dashboard too', values: YES_NO },
  prefillName: { says: 'Name filled in at checkout', values: YES_NO },
  redirect: { says: 'Signs the return from checkout', values: { signed: 'Yes', plain: 'No' } },
  erasure: { says: 'Deletes the customer with the account', values: YES_NO },
  replay: { says: 'Sends a webhook again from your app', values: YES_NO },
}

/** The matrix, one row per capability, and the day its values were last read against the providers' own docs. */
export function billingProvidersTable() {
  const names = Object.keys(PROVIDERS)
  const unknown = [
    ...Object.keys(BILLING_CAPABILITIES).filter(name => !names.includes(name)),
    ...Object.keys(BILLING_CAPABILITIES.polar).filter(key => key !== 'checkedAt' && !WORDS[key]),
  ]
  if (unknown.length) throw new Error(`scripts/docs-lookups/billing-providers.mjs has no words for ${unknown.join(', ')}`)
  const rows = Object.entries(WORDS).map(([key, { says, values }]) => [
    `${says} (${code(key)})`,
    ...names.map((name) => {
      const value = values[String(BILLING_CAPABILITIES[name][key])]
      if (!value) throw new Error(`scripts/docs-lookups/billing-providers.mjs has no words for ${key}: ${BILLING_CAPABILITIES[name][key]}`)
      return value
    }),
  ])
  const checked = [...new Set(names.map(name => BILLING_CAPABILITIES[name].checkedAt))].sort()
  return `${table(['What', ...names.map(name => PROVIDERS[name])], rows)}\n\nLast checked on ${checked[0]} against each provider's own docs.`
}
