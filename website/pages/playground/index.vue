<script setup lang="ts">
// The landing page. The strips page asks a signed-out visitor to sign in
// and brings them back, so both links go there.
useSeoMeta({ title: 'Panels' })
const { isSignedIn } = useAuth()
// The catalog's public promotion, by its code. The link is a campaign link: the
// pricing page reads the code from it, shows the terms and applies them at
// checkout. No line without one that runs now, or on a provider that takes
// none from the catalog. The offer is on the monthly price alone.
const LAUNCH_CODE = 'PANELS20'
const pricing = usePagePath('pricing')
const { activePromotion: promotion } = usePricing({ discount: LAUNCH_CODE })
</script>

<template>
  <div class="page cover">
    <h1>Panels</h1>
    <p>
      Turn an idea and a photo into a three-panel comic strip, drawn by a
      model, and share it by a link anyone can open.
    </p>
    <p>
      <NuxtLink
        :to="{ name: 'strips' }"
        class="primary"
      >
        {{ isSignedIn ? 'Open your strips' : 'Sign in to start a strip' }}
      </NuxtLink>
    </p>
    <p v-if="pricing && promotion">
      <NuxtLink :to="{ path: pricing, query: { discount: LAUNCH_CODE, utm_source: 'panels', utm_campaign: 'launch' } }">
        Studio, paid monthly, is {{ promotion.percentOff }}% off for the first {{ promotion.months }} months
      </NuxtLink>
    </p>
    <p class="muted">
      Panels is the app the
      <a href="https://nuxt-backend.dev/docs/start/tutorial">nuxt-backend tutorial</a>
      builds, part by part.
    </p>
  </div>
</template>
