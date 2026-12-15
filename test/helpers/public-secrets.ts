// What a browser may download from an app must name no secret: no env name
// that holds one, no provider key prefix, and no secret value the build had
// at hand. The starter's end-to-end build (test/e2e/starter.test.ts) plants a
// made-up value for every deployment secret before it builds, then reads its
// public output and its pages with these (guarantee S13).

import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { BACKEND_ENV, type BackendEnvName } from '../../src/convex/core/env-registry'
import { fakeCredential, signingSecret } from './secrets'

/** The env names that hold a secret (a key, a token, a signing secret), the public ones left out. */
export const SECRET_ENV_NAMES: readonly BackendEnvName[] = (Object.keys(BACKEND_ENV) as BackendEnvName[])
  .filter(name => /SECRET|_KEY$|TOKEN/.test(name) && !name.includes('PUBLIC'))

/** The prefixes the providers' keys and secrets start with, each with what it is. */
export const KEY_PREFIXES: ReadonlyArray<[what: string, prefix: RegExp]> = [
  ['a webhook signing secret prefix (whsec_)', /\bwhsec_/],
  ['a Polar token or secret prefix (polar_…_)', /\bpolar_(?:oat|pat|at|rt|whs|cs|ci|sk|pk)_/],
  ['a Stripe key prefix (sk_… or rk_…)', /\b[rs]k_(?:live|test)_/],
  ['a Creem key prefix (creem_)', /\bcreem_/],
  ['an AI Gateway key prefix (vck_)', /\bvck_/],
  // Resend's `re_` is too short to stand alone in minified code: its key's shape.
  ['an email provider API key (re_…)', /\bre_(?:[A-Za-z0-9]{8}_[A-Za-z0-9]{16,}|[A-Za-z0-9]{24,})/],
]

/** A made-up value per secret, in its provider's shape where it has one. */
function canaryValue(name: BackendEnvName): string {
  if (name.endsWith('WEBHOOK_SECRET')) return signingSecret()
  if (name === 'EMAIL_API_KEY') return fakeCredential('re_')
  if (name === 'BILLING_ACCESS_TOKEN') return fakeCredential('polar_oat_')
  if (name === 'AI_GATEWAY_API_KEY') return fakeCredential('vck_')
  return fakeCredential('canary_')
}

/**
 * Sets a made-up value for every secret the deployment alone reads (the app's
 * server reads none of them, so a build that serves them has leaked them)
 * that `env` does not already hold, and returns the values and how to put
 * `env` back.
 */
export function plantSecrets(env: NodeJS.ProcessEnv = process.env): { values: string[], restore: () => void } {
  const planted = SECRET_ENV_NAMES.filter(name => BACKEND_ENV[name].side === 'deployment' && env[name] === undefined)
  for (const name of planted) env[name] = canaryValue(name)
  const values = planted.map(name => env[name]!)
  return { values, restore: () => planted.forEach(name => Reflect.deleteProperty(env, name)) }
}

/**
 * Code that names a secret and gives nothing away. Better Auth's env reader
 * (`ENV` in @better-auth/core) reaches the client bundle whole: a getter per
 * variable that reads `process.env`, which a browser does not have.
 * .github/upstream.json asks for a build a bundler can drop.
 */
const NAMES_NOTHING: readonly RegExp[] = [/get AUTH_SECRET\(\)\{return [\w$]+\(["'`]AUTH_SECRET["'`]\)\}/g]

/** What `text` gives away: each secret env name, key prefix and planted value it carries. */
export function leaksIn(text: string, values: readonly string[] = []): string[] {
  const named = NAMES_NOTHING.reduce((rest, reader) => rest.replace(reader, ''), text)
  return [
    ...SECRET_ENV_NAMES.filter(name => new RegExp(`\\b${name}\\b`).test(named)).map(name => `the env name ${name}`),
    ...KEY_PREFIXES.filter(([, prefix]) => prefix.test(text)).map(([what]) => what),
    ...values.filter(value => text.includes(value)).map(value => `the planted value ${value.slice(0, 8)}…`),
  ]
}

/** The files a browser can read as text: scripts, styles, pages and data. */
const TEXT_FILE = /\.(?:css|html?|js|json|map|mjs|txt|webmanifest|xml)$/

/** Every text file under `dir` that gives something away, as `path: what`, the path relative to `dir`. */
export function leaksUnder(dir: string, values: readonly string[] = []): string[] {
  const files = readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile() && TEXT_FILE.test(entry.name))
    .map(entry => join(entry.parentPath, entry.name))
  return files.flatMap(file => leaksIn(readFileSync(file, 'utf8'), values).map(what => `${relative(dir, file)}: ${what}`))
}
