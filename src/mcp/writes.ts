/**
 * The tools that write: `fix` (`doctor --fix`), `upgrade` and `env_push`,
 * on the dev deployment and the project. Each plans by default and answers
 * its command's `--dry-run --json` envelope; it writes only when the call
 * says `dry_run: false` and `confirm: true` ({@link writes}), and then
 * answers the envelope of the run. `nuxt-backend mcp --prod` lists none of
 * them, so production is written from a terminal alone.
 */
import { z } from 'zod'
import { envelope } from '../cli/contract'
import { envPushData } from '../cli/env'
import { runUpgrade, upgradeEnvelope, upgradeRefusal } from '../cli/upgrade'
import { diagnose, doctorEnvelope, repair, repairsFor } from '../diagnostics/engine'
import { devPushRefusal, runEnvPush } from '../env-push'
import { capabilityArg, localDeployment, toStderr } from './project'
import { defineTool, messageOf, ToolRefusal, writeArgs, writes, type DevTool } from './tools'

/** Where `env push` is explained, which its errors link. */
const ENV_PUSH_DOCS = 'https://nuxt-backend.dev/docs/reference/cli#env-push'

/** A dev deploy key's refusal as the agent reads it: nothing changed, and why. */
function refuseForeignKey(rootDir: string, command: string): void {
  const refusal = devPushRefusal(rootDir)
  if (refusal) throw new ToolRefusal(`${command} refused, and nothing changed: ${refusal}`)
}

export function writeTools(): DevTool[] {
  return [
    defineTool({
      name: 'fix',
      title: 'Doctor fix',
      description: 'What `npx nuxt-backend doctor --fix` repairs on the dev deployment: the managed files, the env, the provider settings and `email sync`. With dry_run (the default), the repairs it would make as `doctor --fix --dry-run --json` prints them; with dry_run: false and confirm: true, it makes them and answers `doctor --fix --json`, `data.repairs` naming the ones it made.',
      input: z.object({ only: z.array(capabilityArg).optional().describe('Repair only these capabilities'), ...writeArgs }),
      readOnly: false,
      run: async ({ only, ...args }, { rootDir }) => {
        const scope = { prod: false, ...(only?.length ? { only } : {}) }
        if (!writes(args)) return doctorEnvelope(await diagnose(rootDir, scope), { prod: false, dryRun: true, repairs: repairsFor(scope.only).map(planned => planned.name) })
        refuseForeignKey(rootDir, 'doctor --fix')
        const repaired = await repair(rootDir, { ...scope, print: toStderr, interactive: false, yes: true })
        const diagnosis = await diagnose(rootDir, repaired.deployedNames === undefined ? scope : { ...scope, deployedNames: repaired.deployedNames })
        return doctorEnvelope(diagnosis, { prod: false, dryRun: false, repairs: repaired.repairs, failedRepairs: repaired.failed })
      },
    }),
    defineTool({
      name: 'upgrade',
      title: 'Upgrade',
      description: 'Upgrade the app to the installed nuxt-backend on the dev deployment: `doctor --fix`\'s repairs of the scaffold, the layout move, the lock, then the package\'s data migrations. It rewrites none of the app\'s code. With dry_run (the default), the plan as `upgrade --dry-run --json` prints it, the same as upgrade_plan; with dry_run: false and confirm: true, the run as `upgrade --json` prints it.',
      input: z.object(writeArgs),
      readOnly: false,
      run: async (args, { rootDir }) => {
        const dryRun = !writes(args)
        const refusal = upgradeRefusal(rootDir, { 'prod': false, 'yes': false, 'dry-run': dryRun })
        if (refusal) throw new ToolRefusal(`upgrade refused, and nothing changed: ${refusal}`)
        return upgradeEnvelope(rootDir, await runUpgrade(rootDir, { dryRun, prod: false, print: toStderr }), false)
      },
    }),
    defineTool({
      name: 'env_push',
      title: 'Env push',
      description: 'Sync the backend\'s env from .env and .env.local onto the dev deployment, filling the required gaps, as `npx nuxt-backend env push` does. Names and outcomes, never a value. With dry_run (the default), what it would set; with dry_run: false and confirm: true, it sets them.',
      input: z.object(writeArgs),
      readOnly: false,
      run: async (args, { rootDir }) => {
        const dryRun = !writes(args)
        refuseForeignKey(rootDir, 'env push')
        const run = await runEnvPush(rootDir, { dryRun }).catch((error: unknown) => {
          throw new ToolRefusal(messageOf(error))
        })
        if (!run) throw new ToolRefusal('No Convex deployment answered: run `npx nuxt-backend dev` once, then call again.')
        const failed = run.results.filter(result => result.outcome === 'failed')
        return envelope('env push', {
          dryRun,
          deployment: localDeployment(rootDir),
          data: envPushData(run),
          errors: [
            ...failed.map(result => ({ code: 'env-set-failed', message: `${result.action.name}: ${result.error ?? 'failed'}`, fix: null, docs: ENV_PUSH_DOCS })),
            ...run.missingRequired.map(name => ({ code: 'env-missing', message: `${name} is required and has no value to push`, fix: null, docs: ENV_PUSH_DOCS })),
          ],
          next: dryRun ? [] : ['npx nuxt-backend doctor'],
        })
      },
    }),
  ]
}
