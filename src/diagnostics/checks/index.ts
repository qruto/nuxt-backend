import { aiSpendLimitFinding, aiGatewayBudgetFinding, aiComponentsFinding, convexGatewayProviderInstalled, namesConvex, routesNameConvex } from './ai'
import { billingDeploymentFindings } from '../../api-doctor'
import type { CapabilityName } from '../../convex/core/capabilities'
import { adminBootstrapFindings, deploymentHasAdmin } from '../../cli/admin'
import { activationFindings } from '../../cli/analytics/activation'
import { consentFindings } from '../../cli/consents'
import { emailPostureFindings, siteOriginFinding } from '../../cli/posture'
import { protectionFindings } from '../../cli/protection'
import { isLocalDeploymentId } from '../../deployment'
import { configuredDeployment } from '../../env-push'
import { monitoringFindings, readUsageLimits, usageAlertsFinding } from '../../monitoring'
import { chosenGateways, chosenRoutes } from '../../named-models'
import { deploymentRoute } from '../context'
import { FIRST_ADMINISTRATOR, PROVIDER_SETTINGS, PUSH_DEPLOYMENT_ENV, REPAIR_FILES, RESCHEDULE_ACCOUNT_DELETIONS, RETRY_BILLING_EFFECTS, SYNC_EMAIL } from '../repairs'
import { overdueDeletionFindings, pagePathFindings } from './auth'
import { billingCatalogFindings, failedEffectFindings, readBillingLaunch, billingProviderFindings, meterUsageReader, productionAdapter, productionBillsIn, productionCatalogCheck, unreadableDeliveryFindings } from './billing'
import { envDefaultsFindings, functionContractFindings, scaffoldFindings } from './data'
import { emailSetupFindings } from './email'
import { installableFindings } from './notifications'
import { guestJobsFinding, protectionInput } from './protection'
import { deploymentEnvCheck, type DoctorCheck, envCheck, liveSiteCheck, webhookRouteCheck } from './shared'

export type { DoctorCheck } from './shared'

/**
 * Every check of `doctor`, registered by the capability it reports on, in
 * the order its findings print. A check reads what it needs from the run's
 * context, which reads each thing once, and `doctor --only` runs only the
 * capabilities it names, so a check of another never reads anything. A
 * check's `fix` is what `doctor --fix` runs for it.
 */
export const CHECKS: Readonly<Record<CapabilityName, readonly DoctorCheck[]>> = {
  auth: [
    envCheck('auth', PUSH_DEPLOYMENT_ENV),
    deploymentEnvCheck('auth', PUSH_DEPLOYMENT_ENV),
    // The paths the deployment serves on and links to, against nuxt.config's.
    { id: 'auth.page-paths', capability: 'auth', run: async (context) => {
      const deployed = await context.authConfig()
      return deployed ? pagePathFindings(context.appConfig, deployed) : []
    } },
    // The first administrator, read off the deployment's auth tables.
    { id: 'auth.admin', capability: 'auth', fix: FIRST_ADMINISTRATOR, run: async context => await context.deployed() === null
      ? []
      : adminBootstrapFindings(await deploymentHasAdmin(context.rootDir, { prod: context.prod }), { prod: context.prod, rootDir: context.rootDir }) },
    // The accounts people asked to delete that are still there a day past their date.
    { id: 'auth.deletions', capability: 'auth', fix: RESCHEDULE_ACCOUNT_DELETIONS, run: async context => await context.deployed() === null ? [] : overdueDeletionFindings(context.rootDir, { prod: context.prod }) },
    { id: 'auth.consents', capability: 'auth', run: context => consentFindings(context.rootDir, { prod: context.prod }) },
    // Under --prod, the origin production's SITE_URL names, compared and never printed.
    { id: 'auth.site-origin', capability: 'auth', run: async (context) => {
      const posture = await context.posture()
      return posture ? siteOriginFinding(posture) : []
    } },
    liveSiteCheck('auth'),
  ],
  data: [
    envCheck('data'),
    deploymentEnvCheck('data', PUSH_DEPLOYMENT_ENV),
    // The generated files, backend.ts with the managed files and the lock, the dev script, the mounts, the agent files, `.env.example`, name collisions.
    { id: 'data.scaffold', capability: 'data', fix: REPAIR_FILES, run: context => scaffoldFindings(context.rootDir, context.appConfig) },
    // The public functions the lock lists, against the deployment's.
    { id: 'data.function-contract', capability: 'data', run: async (context) => {
      const identifiers = await context.identifiers()
      return identifiers ? functionContractFindings(context.rootDir, identifiers) : []
    } },
    // Preview defaults are the project's, read with the dev deployment's login: not part of a production check.
    { id: 'data.env-defaults', capability: 'data', run: async context => !context.prod && await context.deployed() !== null ? envDefaultsFindings(context.rootDir) : [] },
  ],
  jobs: [],
  billing: [
    envCheck('billing', PUSH_DEPLOYMENT_ENV),
    deploymentEnvCheck('billing', PUSH_DEPLOYMENT_ENV),
    webhookRouteCheck('billing'),
    // The catalog against the organization's settings: every half degrades on its own (see collectBillingFindings).
    { id: 'billing.catalog', capability: 'billing', run: context => billingCatalogFindings(context.rootDir, context.env, { deployed: context.deployed(), deployedProvider: context.deployedProvider, prod: context.prod }) },
    // The deployment as the provider sees it: its webhook endpoint, and the customers it maps entities onto.
    { id: 'billing.provider', capability: 'billing', fix: PROVIDER_SETTINGS, run: billingProviderFindings },
    // A sweep the component still wakes for a domain backend.ts dropped, and the spends the provider's meter has not taken.
    { id: 'billing.deployment', capability: 'billing', run: async context => await context.deployed() === null ? [] : billingDeploymentFindings(context.rootDir, { prod: context.prod, ...await meterUsageReader(context) }) },
    // What billing deliveries owed the rest of the app that ran out of tries, on every provider.
    { id: 'billing.effects', capability: 'billing', fix: RETRY_BILLING_EFFECTS, run: async context => await context.deployed() === null ? [] : failedEffectFindings(context.rootDir, { prod: context.prod }) },
    // The deliveries of the last 30 days nothing could read, on every provider.
    { id: 'billing.unreadable', capability: 'billing', run: async context => await context.deployed() === null ? [] : unreadableDeliveryFindings(context.rootDir, { prod: context.prod }) },
    // Under --prod, whether the catalog can sell there: a gap only warns before billing launches.
    { id: 'billing.production', capability: 'billing', run: async (context) => {
      const posture = await context.posture()
      if (!posture) return []
      const launch = await readBillingLaunch(context)
      return productionCatalogCheck(context.rootDir, productionAdapter(posture, context.env), productionBillsIn(posture), launch?.launched ?? true)
    } },
  ],
  email: [
    envCheck('email', PUSH_DEPLOYMENT_ENV),
    deploymentEnvCheck('email', PUSH_DEPLOYMENT_ENV),
    webhookRouteCheck('email'),
    // The topics, the webhook's events and the key's reach, as the deployment's own email sync reads them (a dry run).
    { id: 'email.setup', capability: 'email', fix: [SYNC_EMAIL, PROVIDER_SETTINGS], run: async context => emailSetupFindings(context.rootDir, { prod: context.prod, reachable: await context.deployed() !== null, identifiers: await context.identifiers() }) },
    // Under --prod, what production reports of its own email.
    { id: 'email.production', capability: 'email', run: async (context) => {
      const posture = await context.posture()
      return posture ? emailPostureFindings(posture) : []
    } },
  ],
  notifications: [
    deploymentEnvCheck('notifications', PUSH_DEPLOYMENT_ENV),
    // The installable app iPhone and iPad take web push from: the brand and the two icons.
    { id: 'notifications.installable', capability: 'notifications', run: async context => installableFindings(context.rootDir, context.appConfig, { wanted: true, pushKeys: Boolean(context.env.PUSH_PUBLIC_KEY) || ((await context.deployed()) ?? []).includes('PUSH_PUBLIC_KEY') }) },
  ],
  ai: [
    deploymentEnvCheck('ai', PUSH_DEPLOYMENT_ENV),
    { id: 'ai.components', capability: 'ai', run: context => [aiComponentsFinding(context.rootDir)] },
    webhookRouteCheck('ai'),
    // Under --prod, what caps what model calls cost there.
    { id: 'ai.production', capability: 'ai', run: async (context) => {
      const posture = await context.posture()
      if (!posture) return []
      const cloud = deploymentRoute(context.kind, true).cloud
      return [...aiSpendLimitFinding(context.rootDir, posture), ...aiGatewayBudgetFinding(context.rootDir, posture, { deployed: (await context.deployed()) ?? [], cloud })]
    } },
  ],
  protection: [
    deploymentEnvCheck('protection', PUSH_DEPLOYMENT_ENV),
    // The deployment's names, the keys visible here, and a proof signed with the secret here, which the deployment takes or not.
    { id: 'protection.bot', capability: 'protection', run: async context => protectionFindings(protectionInput(context.rootDir, {
      prod: context.prod,
      deployed: await context.deployed(),
      env: context.env,
      local: !context.prod && isLocalDeploymentId(configuredDeployment(context.rootDir)),
      siteUrl: await context.probeSiteUrl(),
      backendFile: await context.backendFile(),
    })) },
    { id: 'protection.guest-jobs', capability: 'protection', run: async (context) => {
      const deployed = await context.deployed()
      return deployed ? guestJobsFinding(context.rootDir, deployed, { prod: context.prod }) : []
    } },
  ],
  monitoring: [
    deploymentEnvCheck('monitoring', PUSH_DEPLOYMENT_ENV),
    { id: 'monitoring.app', capability: 'monitoring', run: async context => monitoringFindings(context.rootDir, { env: context.env, deployed: await context.deployed(), prod: context.prod }) },
    // Production's own usage warnings: Convex emails the team; the deployment cannot read its usage itself.
    { id: 'monitoring.usage-alerts', capability: 'monitoring', run: async context => context.prod
      ? [usageAlertsFinding(await readUsageLimits(context.rootDir), { convexGateway: convexGatewayProviderInstalled(context.rootDir) && (namesConvex(chosenGateways(context.rootDir)) || routesNameConvex(chosenRoutes(context.rootDir))) })]
      : [] },
    liveSiteCheck('monitoring'),
  ],
  flags: [],
  // The funnel's activation kind, recorded by a backend file.
  analytics: [{ id: 'analytics.activation', capability: 'analytics', run: context => activationFindings(context.rootDir) }],
  hosting: [liveSiteCheck('hosting')],
}
