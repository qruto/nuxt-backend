import type { Resend } from 'resend'

/**
 * The email provider's API client, for an action. Its package is loaded on
 * the first call, not with the module: a query or a mutation of the same
 * file never uses it, and every function pays for what its file imports.
 * Convex runs `import()` in actions only, which is where the provider is
 * called from.
 */
export async function emailProvider(apiKey: string | undefined): Promise<Resend> {
  const { Resend } = await import('resend')
  return new Resend(apiKey)
}
