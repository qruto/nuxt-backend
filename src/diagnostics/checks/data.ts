import type { AppConfig } from '../context'
import { configFileFinding, configPartsOf } from '../../config-file'
import { gatewayKeyFinding, convexGatewayProviderInstalled, provenanceKeyFinding, isModerationKey, moderationKeyFinding, moderationImagesFinding, moderationProvidersFinding } from './ai'
import { devScriptFinding } from '../../cli/dev'
import { DEPLOY_COMMAND } from '../../cli/deploy/host'
import { envExampleFinding } from '../../env-example'
import { bundleDuplicatesFindings } from '../../bundle-duplicates'
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { projectEnvDefaultNames } from '../../env-defaults'
import { BACKEND_ENV, OPTIONAL_DEPLOYMENT_ENV, REQUIRED_DEPLOYMENT_ENV } from '../../convex/core/env-registry'
import { BUCKET_ENV } from '../../convex/data/bucket'
import { deploymentEnvId, finding, type PreflightFinding } from '../findings'
import { billingWebhookSecretHint } from '../preflight'
import { resolveFunctionsDir } from '../../functions-dir'
import { backendLayoutFindings } from '../../api-doctor'
import { lockLocation, readLock } from '../../api-lock'
import { BACKEND_MODULE } from '../../backend-file'
import { missingContractFunctions } from '../../contract'
import { agentFilesFinding, installedVersion } from '../../agents'
import { nameCollisionFinding } from '../../name-collisions'
import { convexConfigFinding } from '../../convex-config'
import { chosenGateways, chosenRoutes, moderationProviders, namedModels, pinnedRegion, usesProvenance } from '../../named-models'
import { monitoringDsnFinding } from '../../monitoring'
import { devInboxFinding, productionEnvFinding, type ProductionPosture } from '../../cli/posture'

/**
 * The files the module generates, against what nuxt.config and app.config
 * declare, with codegen: `config.generated.ts`.
 */
async function generatedFileFindings(rootDir: string, appConfig: () => Promise<AppConfig | null>): Promise<PreflightFinding[]> {
  return [codegenFinding(rootDir), ...configFileFinding(rootDir, await configPartsOf(await appConfig() as never))]
}

/**
 * Verify the composable↔scaffold function contract against the deployment:
 * every name in the contract must exist as a deployed function, or the
 * matching composable silently degrades to undefineds.
 */
export function functionContractFindings(rootDir: string, identifiers: ReadonlySet<string>): PreflightFinding[] {
  // The lock is the contract: each public function it lists, under the one module.
  const lock = readLock(rootDir)
  if (!lock || 'unreadable' in lock) return []
  const missing = missingContractFunctions(identifiers, Object.keys(lock.functions).map(name => `${BACKEND_MODULE}:${name}`))
  return [missing.length === 0
    ? finding('function-contract', 'pass', `The deployment has the ${Object.keys(lock.functions).length} public functions ${lockLocation(rootDir).name} lists.`)
    : finding(
        'function-contract',
        'fail',
        `Deployed functions missing: ${missing.slice(0, 12).join(', ')}${missing.length > 12 ? ` and ${missing.length - 12} more` : ''} — the composables that call them get nothing back.`,
        `The deployment holds another version's push, or backend.ts leaves them out. Push with \`npx nuxt-backend dev\` (\`${DEPLOY_COMMAND}\` for production).`,
      )]
}

/** Filesystem check the startup preflight can't do: has codegen run, and does a host's build get what it wrote? */
function codegenFinding(rootDir: string): PreflightFinding {
  const generated = `${resolveFunctionsDir(rootDir)}/_generated`
  if (!existsSync(join(rootDir, generated))) return finding('convex-codegen', 'warn', `${generated} missing — Convex features no-op until codegen runs.`, 'Run: npx nuxt-backend dev')
  // No git, or no repository: nothing is ignored.
  const ignored = spawnSync('git', ['check-ignore', '--quiet', generated], { cwd: rootDir, stdio: 'ignore', timeout: 10_000 }).status === 0
  return ignored
    ? finding('convex-codegen', 'warn', `${generated} present, but .gitignore names it — a host builds from what you commit, and the app's build fails without it.`, `Take ${generated} out of .gitignore and commit it.`)
    : finding('convex-codegen', 'pass', `${generated} present.`)
}

/**
 * A required var's presence. Set by hand, a generated secret is piped in, so
 * it never sits in the process list or the shell history; under --prod every
 * command names production.
 */
function requiredDeploymentEnvFinding(name: string, isSet: boolean, prod: boolean): PreflightFinding {
  if (isSet) return finding(deploymentEnvId(name), 'pass', `${name} is set on the deployment.`)
  const flag = prod ? ' --prod' : ''
  const byHand = name === 'AUTH_SECRET'
    ? `openssl rand -base64 32 | npx convex env set${flag} AUTH_SECRET`
    : `npx convex env set${flag} ${name} ...`
  return finding(
    deploymentEnvId(name),
    'fail',
    `${name} is not set on the Convex deployment (required — a deploy fails without it).`,
    prod ? `Add it to .env.local and run \`npx nuxt-backend env push --prod --yes\`, or: ${byHand}` : `Run \`npx nuxt-backend env push\` (dev fills it in), or: ${byHand}`,
  )
}

/**
 * An optional var reports its designed degradation when unset.
 * `BACKEND_ENVIRONMENT` is derived, so its fix is the push, not a value.
 */
function optionalDeploymentEnvFinding(name: string, degradation: string, isSet: boolean, { prod }: { prod: boolean }): PreflightFinding {
  const id = deploymentEnvId(name)
  const flag = prod ? ' --prod' : ''
  if (isSet) return finding(id, 'pass', `${name} is set on the deployment.`)
  const fixHint = name === 'BILLING_WEBHOOK_SECRET'
    ? billingWebhookSecretHint(prod)
    : name === 'BACKEND_ENVIRONMENT'
      ? `Run \`npx nuxt-backend env push${flag}\`: it derives ${name} from the deployment's kind.`
      : `Add ${name} to .env.local and run \`npx nuxt-backend env push${flag}\`.`
  return finding(id, 'warn', `${name} is not set (optional): ${degradation}.`, fixHint)
}

const isBucketName = (name: string): boolean => (BUCKET_ENV as readonly string[]).includes(name)

/** The bucket files over 8 MB go to: named whole, or not at all. Half a name is read as none. */
function storageBucketFinding(deployed: readonly string[], { prod }: { prod: boolean }): PreflightFinding {
  const missing = BUCKET_ENV.filter(name => !deployed.includes(name))
  if (missing.length === BUCKET_ENV.length) return finding('storage-bucket', 'pass', 'No storage bucket is named: every file stays in Convex storage.')
  if (missing.length === 0) return finding('storage-bucket', 'pass', 'A storage bucket is named: files over 8 MB go there. The Nuxt app needs STORAGE_ENDPOINT in its own env too, so its security headers let pages reach the bucket.')
  const flag = prod ? ' --prod' : ''
  return finding(
    'storage-bucket',
    'warn',
    `The deployment names half a storage bucket (${missing.join(' and ')} ${missing.length > 1 ? 'are' : 'is'} not set): no new file goes there, and one that is there has no URL.`,
    `Set ${missing.map(name => `\`npx convex env set${flag} ${name}\``).join(' and ')}, or remove the other STORAGE_ names.`,
  )
}

/**
 * Deployment-side env presence (names only — values never read). Two tiers:
 * AUTH_SECRET + SITE_URL are required (fail); the rest are optional and
 * report the designed degradation (warn). The gateway key is needed only
 * once the backend names a model, so it reports on what does. Under
 * --prod, the two switches and the sender report by their values
 * (`posture`): left at a default production cannot run with, they fail.
 */
export function deploymentEnvFindings(rootDir: string, deployed: string[] | null, { prod, local, linked, cloud, posture }: { prod: boolean, local: boolean, linked: boolean, cloud: boolean, posture: ProductionPosture | null }): PreflightFinding[] {
  // A sandbox production publishes the dev inbox's reader on purpose (the star of backend.ts exports it): unset, its demo reads no code.
  const sandboxInbox = prod && posture?.environment === 'sandbox'
  if (!deployed) {
    return [finding('deployment-env', 'warn', 'Could not read the deployment env (no deployment configured, or `npx convex env list` failed).', 'Run `npx nuxt-backend dev` once to set one up, then re-run doctor.')]
  }
  return [
    ...REQUIRED_DEPLOYMENT_ENV.map(name => requiredDeploymentEnvFinding(name, deployed.includes(name), prod)),
    // Bot protection reports its own names, either of which protects (protectionFindings).
    // A name with no finding of its own (the marketing sender, the region) reports nothing yet.
    // The four of the storage bucket report as one (storageBucketFinding).
    // The dev inbox's opt-in reports only once it is set: unset is every app's state, and nothing to say.
    ...Object.entries(OPTIONAL_DEPLOYMENT_ENV).filter(([name]) => !name.startsWith('PROTECTION_') && !isBucketName(name) && BACKEND_ENV[name as keyof typeof BACKEND_ENV].findings.length > 0 && (name !== 'EMAIL_DEV_INBOX' || deployed.includes(name) || sandboxInbox)).map(([name, degradation]) => {
      if (name === 'AI_GATEWAY_API_KEY') return gatewayKeyFinding(deployed, { models: namedModels(rootDir), local, linked, cloud, provider: convexGatewayProviderInstalled(rootDir), prod, region: pinnedRegion(rootDir), gateways: chosenGateways(rootDir), routes: chosenRoutes(rootDir) })
      if (name === 'PROVENANCE_PRIVATE_KEY' || name === 'PROVENANCE_CERTIFICATE') return provenanceKeyFinding(name, deployed, { on: usesProvenance(rootDir), prod })
      if (isModerationKey(name)) return moderationKeyFinding(name, moderationProviders(rootDir), deployed, { prod })
      // Unset in dev is the designed state: the local error log stands in.
      if (name === 'MONITORING_DSN') return monitoringDsnFinding(deployed.includes(name), { prod })
      // Opted into outside production; warns only when left set on production.
      if (name === 'EMAIL_DEV_INBOX') return devInboxFinding({ prod, posture, set: deployed.includes(name) })
      // Under --prod, the switches and the sender by their values.
      const valued = posture ? productionEnvFinding(name, deployed, posture) : null
      if (valued) return valued
      return optionalDeploymentEnvFinding(name, degradation, deployed.includes(name), { prod })
    }),
    storageBucketFinding(deployed, { prod }),
    moderationImagesFinding(rootDir),
    moderationProvidersFinding(rootDir),
  ]
}

/**
 * Whether a new preview deployment starts with the required env: `convex
 * deploy` creates a preview and pushes to it in one run, and the push fails
 * unless the project's preview env defaults hold AUTH_SECRET and SITE_URL or
 * the build's `--cmd` sets them in between. No finding when the defaults
 * cannot be read (a deployment with no cloud project behind it).
 */
export async function envDefaultsFindings(rootDir: string): Promise<PreflightFinding[]> {
  const names = await projectEnvDefaultNames(rootDir, 'preview')
  if (!names) return []
  const missing = REQUIRED_DEPLOYMENT_ENV.filter(name => !names.includes(name))
  return [missing.length === 0
    ? finding('env-defaults', 'pass', 'New preview deployments start with AUTH_SECRET and SITE_URL (project env defaults).')
    : finding(
        'env-defaults',
        'warn',
        `New preview deployments start without ${missing.join(' and ')}: unless the build sets them (\`nuxt-backend deploy --build\` does), their first push fails.`,
        'Run: npx nuxt-backend env push --defaults preview --site-url <the origin new previews start with>',
      )]
}

/** The scaffold's own checks, on local files only: the generated files, `backend.ts` with the managed files and the lock, the dev script, the mounts and routes, the agent files, `.env.example` and name collisions. */
export async function scaffoldFindings(rootDir: string, appConfig: () => Promise<AppConfig | null>): Promise<PreflightFinding[]> {
  return [
    ...await generatedFileFindings(rootDir, appConfig),
    ...await backendLayoutFindings(rootDir),
    ...devScriptFinding(rootDir),
    await convexConfigFinding(rootDir),
    agentFilesFinding(rootDir, installedVersion(rootDir)),
    ...envExampleFinding(rootDir),
    nameCollisionFinding(rootDir),
    ...bundleDuplicatesFindings(rootDir),
  ]
}
