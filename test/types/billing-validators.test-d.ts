import type { Infer } from 'convex/values'
import { describe, expectTypeOf, test } from 'vitest'
import type { BillingConsole, CancelFlowState } from '../../src/convex/billing/types/lifecycle'
import type { Billing, BillingCapabilities, CreditBalance, OpenCheckout, PlanChange, PlanPass, Pricing, QuotaUsage, Subscription } from 'nuxt-backend/billing'
import type { BillingOrder, RefundRecord, UsageEvent } from '../../src/convex/billing/types/options'
import type { RevenueReport } from '../../src/convex/billing/types/revenue'
import type { ReferralCodeView, ReferralConsole, ReferralPreview, ReferralsView } from '../../src/convex/billing/referrals/index'
import type * as validators from '../../src/convex/billing/validators'

// Billing's return validators against the types its functions are written
// to: each pair the same type, field by field, so a field the type gains is
// a field the validator names, or the build fails, rather than a return the
// function's validator refuses at run time.

type Of<Name extends keyof typeof validators> = Infer<(typeof validators)[Name]>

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
    expectTypeOf<Of<'vQuotaUsage'>>().toEqualTypeOf<QuotaUsage>()
    expectTypeOf<Of<'vBillingConsole'>>().toEqualTypeOf<BillingConsole>()
    expectTypeOf<Of<'vRevenueReport'>>().toEqualTypeOf<RevenueReport>()
    expectTypeOf<Of<'vRefundRecord'>>().toEqualTypeOf<RefundRecord>()
    expectTypeOf<Of<'vBillingOrder'>>().toEqualTypeOf<BillingOrder>()
    expectTypeOf<Of<'vUsageEvent'>>().toEqualTypeOf<UsageEvent>()
    expectTypeOf<{ offers: boolean, reasons: Array<Of<'vCancellationReason'>> }>().toEqualTypeOf<CancelFlowState>()
  })

  test('read what the referral views\' types say', () => {
    expectTypeOf<Of<'vReferralCodeView'>>().toEqualTypeOf<ReferralCodeView>()
    expectTypeOf<Of<'vReferralsView'>>().toEqualTypeOf<ReferralsView>()
    expectTypeOf<Of<'vReferralPreview'>>().toEqualTypeOf<ReferralPreview>()
    expectTypeOf<Of<'vReferralConsole'>>().toEqualTypeOf<ReferralConsole>()
  })
})
