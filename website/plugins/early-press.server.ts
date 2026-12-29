import { EARLY_PRESS_SCRIPT } from '~~/shared/early-press'

// The presses that come before the page can answer them (shared/early-press.ts).
// Through `useHead`, as the package manager's script is, so nuxt-security gives
// it the page's nonce, or a hash on a prerendered page.
export default defineNuxtPlugin(() => {
  useHead({ script: [{ key: 'early-press', innerHTML: EARLY_PRESS_SCRIPT, tagPriority: 'critical' }] })
})
