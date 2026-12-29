/**
 * What the checks of one `doctor` run read, each read once, when the first
 * check that needs it asks: the env here, the deployment's env names, its
 * function spec and auth config, production's posture, nuxt.config and
 * backend.ts. A read that cannot be made resolves to `null`, and the checks
 * that need it report nothing, or say why.
 */
import { existsSync } from 'node:fs'
import { readEnvFiles, computeDeployment, deriveDeploymentUrls, resolveSiteUrl } from '../deployment'
import { runConvex } from '../convex-cli'
import { shellEnv, withConfigEnv } from '../shell-env'
import { deploymentEnvNames, deploymentFlags, deploymentFunctionSpec } from '../env-push'
import type { FindingGroup } from './findings'
import { capabilityOfGroup, type CapabilityName } from '../convex/core/capabilities'
import { BACKEND_MODULE, type BackendFile, backendFileOf } from '../backend-file'
import type { ModulePagesOptions } from '../pages'
import { BACKEND_PATH_KEYS, type BackendPaths } from '../convex/core/paths'
import { pathsSourceOf } from '../paths-file'
import type { InstallableOptions } from '../installable'
import { readProductionPosture, type ProductionPosture } from '../cli/posture'
import { readDeployedProvider, type DeployedProvider } from '../cli/billing/target'

/** What doctor reads of the app's nuxt.config: the module's pages, and whether it serves docs for agents. */
export interface AppConfig {
  backend?: { pages?: ModulePagesOptions, installable?: InstallableOptions | false }
  /** nuxt-llms' options: set when the app (or a layer it extends, such as Docus) serves `llms.txt`. */
  llms?: unknown
  modules?: unknown[]
}

/**
 * The app's resolved nuxt.config, loaded once per run however many checks
 * read it; `null` when it does not load, or when the folder has none: a
 * monorepo's root whose `convex.json` points into the app. Nuxt answers its
 * defaults there, which say nothing of the app's own paths, brand or labels.
 * The config may read `.env`, whose values stay out of `process.env` after.
 */
export function appConfigLoader(rootDir: string): () => Promise<AppConfig | null> {
  let loading: Promise<AppConfig | null> | undefined
  return () => loading ??= (async () => {
    try {
      const { loadNuxtConfig } = await import('@nuxt/kit')
      const config = await withConfigEnv(() => loadNuxtConfig({ cwd: rootDir })) as AppConfig & { _nuxtConfigFile?: string }
      // The file it read; only the name it looked for when there is none.
      return config._nuxtConfigFile && existsSync(config._nuxtConfigFile) ? config : null
    }
    catch {
      return null
    }
  })()
}

/** nuxt.config's options for the module once the config loaded, inline ones over its `backend` key (empty when it sets none); `null` when there is none, or it did not load. */
export async function loadedBackendOptions(appConfig: () => Promise<AppConfig | null>): Promise<NonNullable<AppConfig['backend']> | null> {
  const config = await appConfig()
  return config ? pathsSourceOf(config) : null
}

/** Whether the app serves docs for agents: nuxt-llms is configured, or listed as a module. */
export function servesAgentDocs(config: AppConfig | null): boolean {
  return config?.llms !== undefined || (config?.modules ?? []).some(entry => (Array.isArray(entry) ? entry[0] : entry) === 'nuxt-llms')
}

/** The paths the deployment links to and serves on, as `backend:authConfig` reports them. */
export type DeployedAuthConfig = Partial<BackendPaths>

/**
 * The deployment's view of the auth config (`backend:authConfig`): the paths
 * it links to and serves on. Null when unreadable.
 */
export async function deployedAuthConfig(rootDir: string, prod: boolean): Promise<DeployedAuthConfig | null> {
  try {
    const { stdout } = await runConvex(rootDir, ['run', ...deploymentFlags({ prod }), `${BACKEND_MODULE}:authConfig`])
    const parsed = JSON.parse(stdout) as { paths?: Record<string, unknown> }
    const config: DeployedAuthConfig = {}
    for (const key of BACKEND_PATH_KEYS) {
      const value = parsed.paths?.[key]
      if (typeof value === 'string') config[key] = value
    }
    return Object.keys(config).length > 0 ? config : null
  }
  catch {
    return null
  }
}

/**
 * Where model calls run, by the deployment's kind: Convex Cloud (dev,
 * preview, production) may have the Convex AI Gateway, and so may a local
 * deployment linked to a project (`local:`), on that team's plan; an
 * anonymous one (`anonymous:`) never does. Under --prod the deployment is
 * production's, whatever .env.local names, and on Convex Cloud unless it is
 * self-hosted.
 */
export function deploymentRoute(kind: ReturnType<typeof computeDeployment>['kind'], prod: boolean): { local: boolean, linked: boolean, cloud: boolean } {
  if (prod) return { local: false, linked: false, cloud: kind !== 'self-hosted' }
  return { local: ['local', 'anonymous'].includes(kind), linked: kind === 'local', cloud: ['cloud-dev', 'preview', 'production'].includes(kind) }
}

/** What every check of a `doctor` run reads: the run's scope, and each read, made once. */
export interface DoctorContext {
  rootDir: string
  /** The run checks production. */
  prod: boolean
  /** `.env` and `.env.local` with the process env over them. */
  env: Record<string, string | undefined>
  /** The site URL the env names or derives. */
  siteUrl: string | undefined
  /** The kind of the deployment `.env.local` names. */
  kind: ReturnType<typeof computeDeployment>['kind']
  /** Where model calls run on the deployment the run checks ({@link deploymentRoute}). */
  route: { local: boolean, linked: boolean, cloud: boolean }
  /** Whether the run covers the capability a finding group belongs to. */
  wants: (group: FindingGroup) => boolean
  /** The deployment's env names, never values; `null` when it was not reached. */
  deployed: () => Promise<string[] | null>
  /** Under `--prod`, what production's names alone cannot say; `null` otherwise. */
  posture: () => Promise<ProductionPosture | null>
  /** The billing provider the deployment names, read when the env here names none. */
  deployedProvider: () => Promise<DeployedProvider>
  /** The functions the deployment serves, by identifier; `null` when unread. */
  identifiers: () => Promise<ReadonlySet<string> | null>
  /** The paths the deployment links to and serves on; `null` when unread. */
  authConfig: () => Promise<DeployedAuthConfig | null>
  /** The site whose routes are probed: `.env.local`'s, and production's under `--prod`, which its function spec reports. */
  probeSiteUrl: () => Promise<string | undefined>
  /** The deployment's own URL, as its function spec reports it. */
  deploymentUrl: () => Promise<string | null>
  /** The app's resolved nuxt.config; `null` when there is none, or it does not load. */
  appConfig: () => Promise<AppConfig | null>
  /** backend.ts, read; `null` when there is none. */
  backendFile: () => Promise<BackendFile | null>
  /** A computation several checks share: made once per run, under its key. */
  once: <T>(key: string, compute: () => Promise<T>) => Promise<T>
}

/** What a run is asked for: production or not, which capabilities, and what its caller read already. */
export interface DoctorScope {
  prod: boolean
  /** The capabilities to check; all when empty or left out. */
  only?: readonly CapabilityName[]
  /** The deployment's env names when the caller has just listed them (`doctor --fix` after its push); `null` when that listing failed. */
  deployedNames?: string[] | null
  /** Production's posture when the caller reads it too, so it is read once. */
  posture?: Promise<ProductionPosture | null>
}

/** Whether `capability` is in the run's scope. */
export function wantsCapability(only: readonly CapabilityName[] | undefined, capability: CapabilityName): boolean {
  return !only || only.length === 0 || only.includes(capability)
}

/** The context of one run in `rootDir`: nothing is read until a check asks. */
export function createDoctorContext(rootDir: string, { prod, only, deployedNames, posture: given }: DoctorScope): DoctorContext {
  const memo = new Map<string, Promise<unknown>>()
  const once = <T>(key: string, compute: () => Promise<T>): Promise<T> => {
    if (!memo.has(key)) memo.set(key, compute())
    return memo.get(key) as Promise<T>
  }
  const wants = (group: FindingGroup) => wantsCapability(only, capabilityOfGroup(group))
  const env = { ...readEnvFiles(rootDir), ...shellEnv() } as Record<string, string | undefined>
  const siteUrl = resolveSiteUrl({ env, derived: deriveDeploymentUrls(rootDir, env) })
  const kind = computeDeployment(rootDir, env).kind
  const appConfig = appConfigLoader(rootDir)
  const deployed = () => once('deployed', () => deployedNames !== undefined ? Promise.resolve(deployedNames) : deploymentEnvNames(rootDir, { prod }))
  const reached = async () => await deployed() !== null
  const spec = () => once('spec', async () => await reached() ? deploymentFunctionSpec(rootDir, { prod }) : null)
  // The names first, so production's values are read only once they are known.
  const posture = () => once('posture', async () => {
    if (given) return given
    const names = await deployed()
    return prod && names ? readProductionPosture(rootDir, names, wants) : null
  })
  return {
    rootDir,
    prod,
    env,
    siteUrl,
    kind,
    // Under --prod the deployment is production's, whatever .env.local names.
    route: deploymentRoute(kind, prod),
    wants,
    deployed,
    posture,
    deployedProvider: () => once('deployedProvider', async () => prod ? (await posture())?.billingProvider ?? 'unread' : readDeployedProvider(rootDir, await deployed(), false)),
    identifiers: async () => (await spec())?.identifiers ?? null,
    authConfig: () => once('authConfig', async () => await reached() ? deployedAuthConfig(rootDir, prod) : null),
    // An explicit site URL in the shell (a custom domain) still wins under --prod; .env's and .env.local's point at dev.
    probeSiteUrl: async () => prod ? resolveSiteUrl({ env: shellEnv(), derived: null, ...((await spec())?.url ? { url: (await spec())!.url! } : {}) }) : siteUrl,
    deploymentUrl: async () => (await spec())?.url ?? null,
    appConfig,
    backendFile: () => once('backendFile', () => backendFileOf(rootDir)),
    once,
  }
}
