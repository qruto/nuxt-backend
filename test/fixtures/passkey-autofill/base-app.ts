// `nuxt-convex-module/app` for the passkey autofill page
// (test/e2e/passkey-autofill.test.ts): the base module's Nuxt-only entry reads
// `#app`, which a page with no Nuxt app around it cannot resolve. The sign-in
// form makes no server read, so the one function the shared read state imports
// only has to exist.

export function useAsyncQuery(): never {
  throw new Error('useAsyncQuery needs a Nuxt app')
}
