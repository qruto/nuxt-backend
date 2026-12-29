import { firstAdministratorOnFix } from '../cli/admin'
import { askOnTerminal } from '../cli/ask'
import { retryEffectsOnFix } from '../cli/billing/effects'
import { rescheduleErasuresOnFix } from '../cli/erasures'
import { fixProviderSettings, syncEmailOnFix } from '../cli/provider-fix'
import { repairProjectFiles } from '../cli/repair'
import { capabilityOfEnv } from '../convex/core/capabilities'
import { envPushLines, runEnvPush } from '../env-push'
import type { Repair } from './types'

// What `doctor --fix` repairs, each a check's `fix`, in the order a run
// makes them: the files first, then the env the rest reads, then what needs
// the deployment's own answers.

/** The managed files, `config.generated.ts` and the mounts, as `init` writes them. */
export const REPAIR_FILES: Repair = {
  name: 'project files',
  run: async ({ rootDir, print }) => {
    await repairProjectFiles(rootDir, print)
  },
}

/** The env of the capabilities the run covers, as `env push` syncs it: what the checks after it read, so it hands them the names it set. */
export const PUSH_DEPLOYMENT_ENV: Repair = {
  name: 'env push',
  run: async ({ rootDir, prod, print, wants }) => {
    // A name no capability lists is the deployment's own, which `data` covers.
    const run = await runEnvPush(rootDir, { prod, wants: name => wants(capabilityOfEnv(name) ?? 'data') })
    if (!run) {
      print('[nuxt-backend] doctor --fix: no deployment reachable — env not pushed.')
      return { deployedNames: null }
    }
    print(`[nuxt-backend] doctor --fix: env push → ${run.deployment ?? 'deployment'}`)
    for (const line of envPushLines(run, { dryRun: false })) print(line)
    const set = run.results.filter(result => result.outcome === 'set').map(result => result.action.name)
    return { deployedNames: [...new Set([...run.deployedNames, ...set])] }
  },
}

/** The first administrator, when the deployment has none: asked only of a person at a terminal, and a script is told how. */
export const FIRST_ADMINISTRATOR: Repair = {
  name: 'first administrator',
  run: async ({ rootDir, prod, interactive, print }) => {
    await firstAdministratorOnFix(rootDir, { prod, interactive, ask: askOnTerminal, print })
  },
}

/** The email topics, the accounts' segment and the webhook's events, as `email sync` makes them: planned, then made once confirmed. */
export const SYNC_EMAIL: Repair = {
  name: 'email sync',
  run: async ({ rootDir, prod, confirm, print }) => {
    print('[nuxt-backend] doctor --fix: email sync')
    return await syncEmailOnFix(rootDir, { prod, confirm, print }) === 'failed' ? { failed: true } : undefined
  },
}

/** The settings the billing findings recommend, and both providers' webhook endpoints: each change confirmed first. */
export const PROVIDER_SETTINGS: Repair = {
  name: 'provider settings',
  run: async ({ rootDir, prod, confirm, print, wants }) => {
    print('[nuxt-backend] doctor --fix: provider settings')
    const { failed } = await fixProviderSettings(rootDir, { prod, confirm, print, billing: wants('billing'), email: wants('email') })
    return failed.length > 0 ? { failed: true } : undefined
  },
}

/** The billing effects that ran out of tries, run again once confirmed: last, so the emails they owe go out through what the repairs before it mended. */
export const RETRY_BILLING_EFFECTS: Repair = {
  name: 'billing effects',
  run: async ({ rootDir, prod, confirm, print }) => await retryEffectsOnFix(rootDir, { prod, confirm, print }) === 'failed' ? { failed: true } : undefined,
}

/** The account deletions an earlier release left without a call, scheduled again once confirmed: after the env, whose keys their provider parts need. */
export const RESCHEDULE_ACCOUNT_DELETIONS: Repair = {
  name: 'account deletions',
  run: async ({ rootDir, prod, confirm, print }) => await rescheduleErasuresOnFix(rootDir, { prod, confirm, print }) === 'failed' ? { failed: true } : undefined,
}

/** Every repair, in the order a run makes them. */
export const REPAIRS: readonly Repair[] = [REPAIR_FILES, PUSH_DEPLOYMENT_ENV, FIRST_ADMINISTRATOR, SYNC_EMAIL, PROVIDER_SETTINGS, RETRY_BILLING_EFFECTS, RESCHEDULE_ACCOUNT_DELETIONS]
