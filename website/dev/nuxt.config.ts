// The website's dev-only layer: what the maintainer uses while the site runs
// under `nuxt dev` (pages/__parts.vue, and the review notes of
// scripts/try/layer), and no build sees. website/nuxt.config.ts extends it
// under `$development` alone; under layers/ it would not be: Nuxt extends
// every folder there in every build.
export default defineNuxtConfig({
  extends: ['../../scripts/try/layer'],
})
