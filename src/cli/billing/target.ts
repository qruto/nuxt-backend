import { billingProviderName } from '../../convex/billing/providers/index'
import type { BillingProviderName } from '../../convex/billing/providers/types'
import { billingEnvironment, parseBackendEnvironment } from '../../convex/core/environment'
import { runConvex } from '../../convex-cli'
import { deploymentFlags } from '../../env-push'
import { shellEnv } from '../../shell-env'
import type { Environment } from './provider'

// Whose key BILLING_ACCESS_TOKEN is. A provider's secret key goes to that
// provider alone, so every CLI path that reaches one resolves the name here,
// beside the key, and a Polar client takes only a target named Polar's.

/** Where the CLI reaches the billing provider, and as whom. */
export interface ProviderTarget {
  /** The provider the key is for: the only one it is ever sent to. */
  provider: BillingProviderName
  accessToken: string
  environment: Environment
}

/** A target whose key is Polar's: what a Polar client is built from. */
export type PolarTarget = ProviderTarget & { provider: 'polar' }

/** The deployment's own `BILLING_PROVIDER`: `unset` when it lists none, `unread` when its names, or the value of the one it lists, could not be read. */
export type DeployedProvider = string | 'unset' | 'unread'

/** Read {@link DeployedProvider}: the value only when `names`, the deployment's env names (`null` when they could not be read), list it. It is no secret. */
export async function readDeployedProvider(rootDir: string, names: readonly string[] | null, prod: boolean): Promise<DeployedProvider> {
  if (!names) return 'unread'
  if (!names.includes('BILLING_PROVIDER')) return 'unset'
  try {
    return (await runConvex(rootDir, ['env', 'get', ...deploymentFlags({ prod }), 'BILLING_PROVIDER'])).stdout.trim() || 'unread'
  }
  catch {
    return 'unread'
  }
}

/** The env a key and its name are read from, and what the deployment says when that env names no provider. */
export interface KeySource {
  /** `.env`, `.env.local` and the process env over them. */
  env: Readonly<Record<string, string | undefined>>
  /** The key is production's, out of the process env: a name in `.env.local` is dev's, and says nothing of it. */
  production: boolean
  deployed: () => Promise<DeployedProvider>
}

/** The provider a key is for, or why that can't be told, with what settles it: no provider is sent the key then. */
export type KeyOwner = { provider: BillingProviderName } | { unsettled: string }

const NAME_IT = 'Set BILLING_PROVIDER (polar, stripe, dodo or creem) beside BILLING_ACCESS_TOKEN'

/**
 * Whose key `BILLING_ACCESS_TOKEN` is: the provider named beside it, else
 * the one its deployment names, else Polar, which an app that names none
 * sells through. A name the package does not know settles nothing, nor does
 * a deployment that can't be read, nor a production key with no name
 * anywhere while `.env.local` names another provider for dev.
 */
export async function keyOwner({ env, production, deployed }: KeySource): Promise<KeyOwner> {
  const beside = (production ? shellEnv() : env).BILLING_PROVIDER?.trim()
  const named = beside || await deployed()
  if (!beside && named === 'unread') return { unsettled: `The deployment's BILLING_PROVIDER could not be read, so whose key BILLING_ACCESS_TOKEN is can't be told. ${NAME_IT}.` }
  const name = !beside && named === 'unset' ? undefined : named
  const dev = env.BILLING_PROVIDER?.trim()
  if (!name && dev && dev.toLowerCase() !== 'polar') {
    return { unsettled: `Neither the shell nor the production deployment names a BILLING_PROVIDER, and the local env names ${dev}, so whose key BILLING_ACCESS_TOKEN is can't be told. ${NAME_IT} in the shell.` }
  }
  try {
    return { provider: billingProviderName(name) }
  }
  catch (error) {
    return { unsettled: (error as Error).message.replace('[nuxt-backend] ', '') }
  }
}

/**
 * The key, its provider and its environment, as `doctor`, `doctor --fix` and
 * `env rotate` reach the billing provider: the local env for the dev
 * deployment, the shell alone under `--prod` (a CI secret), since `.env` and
 * `.env.local` hold dev's. Production bills live unless that
 * env names another kind. `null` without a key.
 */
export async function billingProviderTarget(env: KeySource['env'], prod: boolean, deployed: KeySource['deployed']): Promise<ProviderTarget | { unsettled: string } | null> {
  const source = prod ? shellEnv() : env
  const accessToken = source.BILLING_ACCESS_TOKEN
  if (!accessToken) return null
  const owner = await keyOwner({ env, production: prod, deployed })
  if ('unsettled' in owner) return owner
  const kind = parseBackendEnvironment(source.BACKEND_ENVIRONMENT) ?? (prod ? 'production' : undefined)
  return { provider: owner.provider, accessToken, environment: billingEnvironment(kind) }
}

/** Whether a target's key is Polar's. */
export function isPolarTarget(target: ProviderTarget | { unsettled: string } | null): target is PolarTarget {
  return target !== null && 'provider' in target && target.provider === 'polar'
}
