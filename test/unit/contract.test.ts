import { describe, expect, it } from 'vitest'
import { lockOf, packagedFunctions } from '../../src/api-lock'
import { missingContractFunctions, REQUIRED_FUNCTION_EXPORTS } from '../../src/contract'

/**
 * The functions the CLI runs on a deployment (`convex run backend:<name>`),
 * or the backend schedules for itself (the gift sweep, the billing outbox, the app's `'event:recorded'` hook),
 * not a composable: internal on purpose, so the lock leaves them out.
 */
const RUN_BY_THE_CLI = ['startFreePlan', 'handOverCustomer', 'runGiftSweep', 'runBillingEffects', 'previewEmails', 'sendEmailPreview', 'sendSequenceEmail', 'sweepSequence', 'syncEmail', 'runDelivery', 'runErasure', 'runHooks', 'resumeAfterRestore']

/**
 * The contract doctor verifies is the lock, built from the package's list of
 * functions. Every name the composables call (REQUIRED_FUNCTION_EXPORTS) must
 * be a public function of the list, so the star of `backend.ts` still serves
 * it — otherwise a composable would read a function no app deploys.
 */
describe('REQUIRED_FUNCTION_EXPORTS ↔ the package\'s functions', () => {
  const functions = packagedFunctions()
  const visibility = new Map(functions.map(fn => [fn.name, fn.visibility]))

  it.each(Object.entries(REQUIRED_FUNCTION_EXPORTS))('every %s name is a function of the manifest, public unless the CLI runs it', (_module, names) => {
    for (const name of names) expect(visibility.get(name), name).toBe(RUN_BY_THE_CLI.includes(name) ? 'internal' : 'public')
  })

  it('is in the lock the star deploys, but for what the CLI runs', () => {
    const locked = Object.keys(lockOf(functions).functions)
    const called = Object.values(REQUIRED_FUNCTION_EXPORTS).flat().filter(name => !RUN_BY_THE_CLI.includes(name))
    expect(locked).toEqual(expect.arrayContaining(called))
  })
})

describe('missingContractFunctions', () => {
  it('measures a deployment against the contract it is given', () => {
    const contract = ['backend:getPricing', 'backend:getCredits', 'backend:getEmailStatus']
    expect(missingContractFunctions(new Set(contract), contract)).toEqual([])
    expect(missingContractFunctions(new Set(['backend:getPricing', 'billing:getCredits']), contract)).toEqual(['backend:getCredits', 'backend:getEmailStatus'])
  })
})
