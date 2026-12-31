import { shallowRef } from 'vue'
import type { PricedPromotion } from '../../../convex/billing/types/records.js'
import type { CheckoutOptions } from '../composables/use-billing'
import type { UseCampaignReturn } from '../composables/use-campaign'
import { getBackendError } from '../../core/utils/backend-error'

// A checkout from a pricing view carries the address's campaign the same
// way wherever it starts — `usePricingTable`'s plan and pack buttons and a
// gifted plan's switch: the view's promotion on a price it is offered on,
// else the campaign link's own code, one discount per checkout. One the
// server refuses is said before anything is paid: the checkout does not
// open, the view stops showing it, and the next press buys at the regular
// price.

/** The discounts a pricing view may sell with, less the ones the server refused on this page. */
export interface PageDiscounts {
  /** The promotion the view asks the pricing for (`usePricingTable({ discount })`): its own key or code, else the campaign link's code. */
  asked: () => string | undefined
  /** The campaign link's code. */
  code: () => string | undefined
  /** Whether a promotion may show: not once the server refused the one asked for, with no other to ask for. */
  offers: () => boolean
  /** Stop offering a discount the server refused. */
  refuse: (discount: string) => void
}

/** The discounts of one pricing view: `own`, where the view names a promotion itself, and the campaign link's code. */
export function pageDiscounts(campaign: Pick<UseCampaignReturn, 'discountCode'>, own: () => string | undefined = () => undefined): PageDiscounts {
  const refused = shallowRef<readonly string[]>([])
  const standing = (discount: string | undefined) => (discount !== undefined && refused.value.includes(discount) ? undefined : discount)
  const code = () => standing(campaign.discountCode.value)
  const asked = () => standing(own()) ?? code()
  return {
    asked,
    code,
    offers: () => refused.value.length === 0 || asked() !== undefined,
    refuse: (discount) => {
      refused.value = [...refused.value, discount]
    },
  }
}

/** What a pricing view's checkout reads. */
export interface PricingCheckoutContext {
  /** The address's campaign: its UTM attribution. */
  campaign: Pick<UseCampaignReturn, 'attribution'>
  /** The view's promotion and the campaign link's code. */
  discounts: PageDiscounts
  /** The promotion that runs now (`usePricing().activePromotion`). */
  active: () => PricedPromotion | undefined
  /** Every currency the catalog prices (`usePricing().currencies`). */
  currencies: () => string[]
}

/** The campaign's part of one checkout: a discount, and the attribution. */
export type CampaignCheckoutOptions = Pick<CheckoutOptions, 'discount' | 'discountCode' | 'utm'>

/** A pricing view's checkout, as far as the campaign and the currency go. */
export interface PricingCheckout {
  /**
   * The currency a checkout of a price shown in `currency` pays in: a
   * product the catalog prices in one currency only shows, and is paid, in
   * that one whatever the page's. Named only where the catalog prices more
   * than one; a single-currency checkout keeps the provider's own.
   */
  payIn: (currency: string | undefined) => { currency?: string }
  /**
   * Start a checkout with the campaign: the view's promotion, on a price it
   * is `offered` on, in the place of the campaign link's code (one discount
   * per checkout), else that code. A view that shows a promotion for the
   * campaign link's own code sends the code. When the server refuses the
   * discount (an expired, used-up or unknown code, a promotion no longer
   * redeemed), the view stops offering it and the refusal is thrown: nobody
   * reaches a payment page at a price they were not told.
   */
  withCampaign: <T>(offered: boolean, start: (options: CampaignCheckoutOptions) => Promise<T>) => Promise<T>
}

/** A refusal of a checkout's discount: an expired, used-up or unknown campaign code, a promotion no longer redeemed, or a code of an account that had too many refused. */
function refusedDiscount(failure: unknown): boolean {
  const refusal = getBackendError(failure)
  const { field, limit } = (refusal?.data ?? {}) as { field?: unknown, limit?: unknown }
  return (refusal?.code === 'invalid_input' && (field === 'discountCode' || field === 'discount')) || (refusal?.code === 'rate_limited' && limit === 'discountCode')
}

/** The campaign and currency rules of one pricing view's checkouts. */
export function pricingCheckout({ campaign, discounts, active, currencies }: PricingCheckoutContext): PricingCheckout {
  return {
    payIn: currency => (currency && currencies().length > 1 ? { currency } : {}),
    withCampaign: async (offered, start) => {
      const utm = campaign.attribution.value
      const asked = discounts.asked()
      const code = discounts.code()
      // The view's promotion, unless what it shows is the campaign link's own code: that goes as the code.
      const promotion = offered && asked !== code ? active()?.key : undefined
      const sent = promotion ? asked : code
      try {
        return await start({ ...(utm ? { utm } : {}), ...(promotion ? { discount: promotion } : code ? { discountCode: code } : {}) })
      }
      catch (failure) {
        if (sent && refusedDiscount(failure)) discounts.refuse(sent)
        throw failure
      }
    },
  }
}
