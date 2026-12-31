<script setup lang="ts">
// The home page, for people who don't know your app yet. Start with the
// headline, the line under it and the description that search results show.
// The rest is true of the app as it is. The prices come from your catalog,
// backend/billing.catalog.ts, and stay away while the app sells nothing.
const { brand } = useBackendConfig()
const { isSignedIn } = useAuth()
const login = usePagePath('login')
const sells = useSells()
// An app can sell credits alone: then there is no plan to cancel.
const { plans } = usePricing({ enabled: sells })
const sellsPlans = computed(() => plans.value?.some(plan => !plan.free && !plan.retired))

useSeoMeta({
  title: () => brand.name || 'Your app',
  description: 'Say in one line what your app does. Search results show this text under the title.',
})

const start = computed(() => (isSignedIn.value ? { to: '/app', text: 'Open the app' } : { to: login.value ?? '/app', text: 'Get started' }))
</script>

<template>
  <div class="home">
    <header class="wide hero">
      <div>
        <h1>Say in one line what your app does</h1>
        <p class="lead">
          Then say who it is for, and what they can do with it five minutes after they sign up.
        </p>
        <p class="row">
          <NuxtLink
            :to="start.to"
            class="button primary large"
          >
            {{ start.text }}
          </NuxtLink>
          <a
            v-if="sells"
            href="#prices"
            class="button large"
          >
            See the prices
          </a>
        </p>
      </div>
      <!-- What happens after "Get started". A screenshot of your app works here too. -->
      <SignInPicture />
    </header>

    <div class="wide gains">
      <div>
        <WorkspacePicture />
        <h2>Bring your people</h2>
        <p>Invite someone by email. They join your workspace and see what you see.</p>
      </div>
      <div>
        <NotificationPicture />
        <h2>Hear about what matters</h2>
        <p>News waits for you under the bell. You choose what else comes by email.</p>
      </div>
    </div>

    <div
      v-if="sells"
      id="prices"
      class="wide prices"
    >
      <!-- In the HTML from the start. Its buttons start to work once a visitor scrolls here. -->
      <LazyPricingTable
        hydrate-on-visible
        title="Prices"
      />
    </div>

    <div class="wide questions">
      <h2>Good to know</h2>
      <div>
        <details>
          <summary>Do I need a password?</summary>
          <p>No. We email you a code, or you save a passkey and use your fingerprint, your face or your device's PIN.</p>
        </details>
        <details>
          <summary>Can I use it with other people?</summary>
          <p>Yes. Open Settings and invite them by email. You decide who is an administrator and who is a member.</p>
        </details>
        <details v-if="sellsPlans">
          <summary>Can I cancel my plan?</summary>
          <p>Yes, at any time, on the page with the prices. You keep the plan until the end of the time you paid for.</p>
        </details>
        <details>
          <summary>What happens to my data if I leave?</summary>
          <p>It is yours. Under Security you can download it, and delete your account.</p>
        </details>
      </div>
    </div>
  </div>
</template>

<style scoped>
.home { display: grid; gap: clamp(4.5rem, 11vw, 9rem); padding-block: clamp(1rem, 5vw, 4rem) clamp(4rem, 9vw, 7rem); }
h2 { margin: 0; font-size: 1.5rem; line-height: 1.2; letter-spacing: -0.02em; }

.hero { display: grid; gap: 3rem clamp(2rem, 6vw, 5rem); align-items: center; }
.hero h1 { font-size: clamp(2.75rem, 7.2vw, 5rem); line-height: 1; letter-spacing: -0.045em; font-weight: 700; text-wrap: balance; }
.hero .lead { max-width: 32ch; margin-block: 1.5rem 2rem; }
.hero .row { margin: 0; }

.gains { display: grid; gap: 3rem clamp(1.5rem, 4vw, 3rem); }
.gains h2 { margin-block: 1.5rem 0.5rem; }
.gains p { max-width: 42ch; margin: 0; }

.prices { scroll-margin-top: 2rem; }

.questions { display: grid; gap: 1.5rem clamp(2rem, 6vw, 5rem); }
details { border-block-end: 1px solid var(--bk-edge); }
summary { padding-block: 1rem; font-size: 1.125rem; font-weight: 600; cursor: pointer; }
details p { max-width: 60ch; margin: 0; padding-block: 0 1.25rem; }

@media (min-width: 48rem) {
  .gains { grid-template-columns: 7fr 5fr; }
  .questions { grid-template-columns: 5fr 7fr; }
  .questions h2 { line-height: 3.75rem; }
}
@media (min-width: 60rem) {
  .hero { grid-template-columns: 7fr 5fr; }
}
</style>
