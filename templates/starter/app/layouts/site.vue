<script setup lang="ts">
// The frame of the public pages: the home page, prices, blog and legal pages.
// nuxt.config.ts names them in `routeRules`; every other page is in default.vue.
const { brand } = useBackendConfig()
const { isSignedIn } = useAuth()
const sells = useSells()
const pricing = usePagePath('pricing')
const privacy = usePagePath('privacy')
const terms = usePagePath('terms')
// Mounted with `billing.lifecycle.cancelPage`: German law wants its link on every page, in these words or as clear.
const cancel = usePagePath('cancel')
</script>

<template>
  <div class="site">
    <AppShell :switcher="false">
      <template #brand>
        <NuxtLink to="/">
          {{ brand.name || 'Your app' }}
        </NuxtLink>
      </template>
      <template #nav>
        <NuxtLink
          v-if="sells && pricing"
          :to="pricing"
        >
          Pricing
        </NuxtLink>
        <NuxtLink to="/blog">
          Blog
        </NuxtLink>
      </template>
      <template #actions>
        <NuxtLink
          v-if="isSignedIn"
          to="/app"
          class="button"
        >
          Open the app
        </NuxtLink>
      </template>
      <slot />
    </AppShell>
    <footer class="footer">
      <NuxtLink to="/">
        {{ brand.name || 'Your app' }}
      </NuxtLink>
      <nav aria-label="More pages">
        <NuxtLink to="/blog">
          Blog
        </NuxtLink>
        <NuxtLink
          v-if="privacy"
          :to="privacy"
        >
          Privacy
        </NuxtLink>
        <NuxtLink
          v-if="terms"
          :to="terms"
        >
          Terms
        </NuxtLink>
        <NuxtLink
          v-if="cancel"
          :to="cancel"
        >
          Cancel contracts here
        </NuxtLink>
      </nav>
    </footer>
  </div>
</template>

<style scoped>
.site { display: flex; flex-direction: column; min-height: 100dvh; }
.site > [data-shell='root'] { flex: 1; min-height: 0; }
/* The header and the footer start where the text does. */
.site :deep([data-shell='header']), .footer { padding-inline: max(1rem, 50% - 36rem); }
.footer { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 0.75rem 2rem; padding-block: 1.5rem; border-block-start: 1px solid var(--bk-edge); }
.footer a { color: inherit; text-decoration: none; }
.footer a:hover { text-decoration: underline; }
</style>
