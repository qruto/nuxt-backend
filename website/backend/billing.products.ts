import type { CommerceConfig } from 'nuxt-backend/billing'

// What Panels sells at Stripe Managed Payments, Dodo Payments or Creem, the
// providers `BILLING_PROVIDER` can name besides Polar. `billing sync` writes
// Polar's products only, so create Panels' products in that provider's
// dashboard and put their ids here, by catalog key: Studio's monthly price
// under `studio`, its yearly one under `studio:year`, and each pack under its
// key. On Stripe the id is the price's (`price_…`), on Dodo and Creem the
// product's. The free plan needs none. Polar ignores this file: its ids are in
// billing.generated.ts. https://nuxt-backend.dev/docs/services/merchants
export const products: CommerceConfig['products'] = {
  sandbox: {
    // creem sandbox ids:
    // 'studio': 'prod_Kc2Rv4LqnBePEpA52VWzR',
    // 'studio:year': 'prod_2T8RW70vfr8EakOe2aOqDw',
    // 'credits100': 'prod_6Avq3cHUuz9QahelktvMp0',
    // 'credits500': 'prod_2jERyCT9oDauCBKClQS07k',
    // dodo sandbox ids:
    // 'studio': 'pdt_0Nt6f3u4z4IgJnoTrUuaj',
    // 'studio:year': 'pdt_0Nt6f3xLT0sA2z72fxvi4',
    // 'credits100': 'pdt_0Nt6f405SRDPLNdUfL1Js',
    // 'credits500': 'pdt_0Nt6f434YgEsJuGulWbl6',
    // stripe (active):
    'studio': 'price_1UheywEoDXHKkM9KcOabdkgx',
    'studio:year': 'price_1Uhez6EoDXHKkM9KSiSdiL1Q',
    'credits100': 'price_1UhezHEoDXHKkM9KLLudZK0G',
    'credits500': 'price_1UhezSEoDXHKkM9KZMADfBhg',
  },
  production: {},
}
