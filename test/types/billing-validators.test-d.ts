import type { Infer } from 'convex/values'
import { describe, expectTypeOf, test } from 'vitest'
import type { AdminBilling, CancelFlow, CancellationRequest, Withdrawal } from '../../src/convex/billing/types/lifecycle'
import type { Billing, BillingCapabilities, CreditBalance, OpenCheckout, PlanChange, PlanPass, Pricing, Quota, Subscription } from 'nuxt-backend/billing'
import type { Refund } from '../../src/convex/billing/providers/records'
import type { Order, UsageEvent } from '../../src/convex/billing/types/options'
import type { AdminRevenue } from '../../src/convex/billing/types/revenue'
import type { ReferralCode, AdminReferrals, ReferralPreview, Referrals } from '#hub/referrals'
import type * as validators from '../../src/convex/billing/validators'

// Billing's return validators against the types its functions are written
// to: each pair the same type, field by field, so a field the type gains is
// a field the validator names, or the build fails, rather than a return the
// function's validator refuses at run time.

type Of<Name extends keyof typeof validators> = Infer<(typeof validators)[Name]>
/** Each member of a union as one object, as a validator reads it. */
type Flat<T> = T extends unknown ? { [Key in keyof T]: T[Key] } : never

describe('billing\'s return validators', () => {
  test('read what getBilling\'s types say', () => {
    expectTypeOf<Of<'vBilling'>>().toEqualTypeOf<Billing>()
    expectTypeOf<Of<'vSubscription'>>().toEqualTypeOf<Subscription>()
    expectTypeOf<Of<'vPlanChange'>>().toEqualTypeOf<PlanChange>()
    expectTypeOf<Of<'vPlanPass'>>().toEqualTypeOf<PlanPass>()
    expectTypeOf<Of<'vCreditBalance'>>().toEqualTypeOf<CreditBalance>()
    expectTypeOf<Of<'vOpenCheckout'>>().toEqualTypeOf<OpenCheckout>()
    expectTypeOf<Of<'vBillingCapabilities'>>().toEqualTypeOf<BillingCapabilities>()
  })

  test('read what the pricing, the quotas and the console\'s types say', () => {
    expectTypeOf<Of<'vPricing'>>().toEqualTypeOf<Pricing>()
    expectTypeOf<Of<'vQuotaUsage'>>().toEqualTypeOf<Quota>()
    expectTypeOf<Of<'vAdminBilling'>>().toEqualTypeOf<AdminBilling>()
    expectTypeOf<Of<'vAdminRevenue'>>().toEqualTypeOf<AdminRevenue>()
    expectTypeOf<Of<'vRefund'>>().toEqualTypeOf<Refund>()
    expectTypeOf<Of<'vOrder'>>().toEqualTypeOf<Order>()
    expectTypeOf<Of<'vUsageEvent'>>().toEqualTypeOf<UsageEvent>()
    expectTypeOf<{ offers: boolean, reasons: Array<Of<'vCancellationReason'>> }>().toEqualTypeOf<CancelFlow>()
  })

  test('read what the cancel page sends and the withdrawal button reads', () => {
    expectTypeOf<Of<'vCancellationRequest'>>().toEqualTypeOf<CancellationRequest>()
    expectTypeOf<Of<'vWithdrawal'>>().toEqualTypeOf<Flat<Withdrawal>>()
  })

  test('read what the referral views\' types say', () => {
    expectTypeOf<Of<'vReferralCodeView'>>().toEqualTypeOf<ReferralCode>()
    expectTypeOf<Of<'vReferrals'>>().toEqualTypeOf<Referrals>()
    expectTypeOf<Of<'vReferralPreview'>>().toEqualTypeOf<ReferralPreview>()
    expectTypeOf<Of<'vReferralConsole'>>().toEqualTypeOf<AdminReferrals>()
  })
})
