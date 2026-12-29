import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { readEnvFiles } from '../../deployment'
import { finding, type PreflightFinding } from '../findings'
import { type BackendFile, setsOption } from '../../backend-file'
import { aiFeatures } from '../../named-models'
import { PROD_SECRET_HINT, type ProtectionDoctorInput } from '../../cli/protection'
import { shellEnv } from '../../shell-env'

/**
 * A job queue open to signed-out visitors needs PROTECTION_PROOF_SECRET on
 * the deployment: the visitor's cookie and the proof that names it are
 * signed with it, and without it every guest job is refused.
 */
export function guestJobsFinding(rootDir: string, deployed: readonly string[], { prod }: { prod: boolean }): PreflightFinding[] {
  if (!aiFeatures(rootDir).guestJobs) return []
  if (deployed.includes('PROTECTION_PROOF_SECRET')) return [finding('protection-guest-jobs', 'pass', 'Guest jobs are on, and PROTECTION_PROOF_SECRET signs the visitor cookie and proof they need.')]
  return [finding(
    'protection-guest-jobs',
    'warn',
    'A job queue lets signed-out visitors start jobs (`guest`), but PROTECTION_PROOF_SECRET is not set on the deployment: no proof names a visitor, so every guest job is refused.',
    prod
      ? `${PROD_SECRET_HINT} Where the app has no BotID (off Vercel, say), set the challenge keys too: with the secret alone, production refuses every sign-in code request.`
      : 'Add PROTECTION_PROOF_SECRET to .env.local and run `npx nuxt-backend env push`; the Nuxt server needs the same value.',
  )]
}

/**
 * What the bot protection checks read. Under --prod, .env and .env.local
 * hold dev's values: only the shell (CI's env, say) speaks for
 * production's app, and theirs are what it must not share. A Vercel
 * link (or a run on Vercel) says the app's server signs proofs.
 */
export function protectionInput(rootDir: string, { prod, deployed, env, local, siteUrl, backendFile }: { prod: boolean, deployed: string[] | null, env: Record<string, string | undefined>, local: boolean, siteUrl: string | undefined, backendFile: BackendFile | null }): ProtectionDoctorInput {
  // The key of defineBackend that turns each on.
  return {
    env: prod ? shellEnv() : env,
    ...(prod ? { devEnv: readEnvFiles(rootDir) } : {}),
    deployed,
    prod,
    local,
    vercel: shellEnv().VERCEL === '1' || existsSync(join(rootDir, '.vercel', 'project.json')),
    waitlist: setsOption(backendFile, 'access.waitlist') === true,
    contact: setsOption(backendFile, 'email.contact') === true,
    ...(siteUrl ? { siteUrl } : {}),
  }
}
