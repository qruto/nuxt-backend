/**
 * The tools that write: `fix` (`doctor --fix`) and `env_push`,
 * on the dev deployment and the project. Each plans by default and answers
 * its command's `--dry-run --json` envelope; it writes only when the call
 * says `dry_run: false` and `confirm: true` ({@link writes}), and then
 * answers the envelope of the run. `nuxt-backend mcp --prod` lists none of
 * them, so production is written from a terminal alone.
 */
import { z } from 'zod'
import { deploymentOf, envelope } from '../cli/contract'
import { envPushOutcome } from '../cli/env'
import { diagnose, doctorEnvelope, repair, repairsFor } from '../diagnostics/engine'
import { runEnvPush } from '../env-push'
import { capabilityArg, toStderr } from './project'
import { defineTool, messageOf, ToolRefusal, writeArgs, writes, type DevTool } from './tools'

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
        const repaired = await repair(rootDir, { ...scope, print: toStderr, interactive: false, yes: true })
        const diagnosis = await diagnose(rootDir, repaired.deployedNames === undefined ? scope : { ...scope, deployedNames: repaired.deployedNames })
        return doctorEnvelope(diagnosis, { prod: false, dryRun: false, repairs: repaired.repairs, failedRepairs: repaired.failed })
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
        const run = await runEnvPush(rootDir, { dryRun }).catch((error: unknown) => {
          throw new ToolRefusal(messageOf(error))
        })
        if (!run) throw new ToolRefusal('No Convex deployment answered: run `npx nuxt-backend dev` once, then call again.')
        return envelope('env push', { dryRun, deployment: deploymentOf(rootDir), ...envPushOutcome(run), next: dryRun ? [] : ['npx nuxt-backend doctor'] })
      },
    }),
  ]
}
