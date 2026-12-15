// How the package's plugins reach the error-reporting SDK (@sentry/nuxt)
// without importing it: a static import would put the SDK in every page's
// initial JavaScript, which the start at idle (./idle.client.ts) keeps it
// out of. The SDK is handed over once it may be used: by ./eager.client.ts
// when it starts with the app, by ./idle.client.ts once it started at idle.
// This file imports its type alone.
type Sdk = typeof import('@sentry/nuxt')

let sdk: Sdk | undefined
const waiting: Array<(sdk: Sdk) => void> = []

/** Run `use` with the SDK: at once once it was handed over, else when it is, in the order asked. */
export function withSdk(use: (sdk: Sdk) => void): void {
  if (sdk) use(sdk)
  else waiting.push(use)
}

/** Hand the SDK over, and run what waited for it. */
export function handOver(module: Sdk): void {
  sdk = module
  for (const use of waiting.splice(0)) use(module)
}
