import { describe, expect, it } from 'vitest'
import { REQUIRED_FUNCTION_EXPORTS } from '../../../src/contract'
import { BACKEND_FILE_TEMPLATES } from '../../../src/templates'
import { SENSITIVE_ACTIONS } from '../../../src/convex/core/sensitive-actions'
import { BACKEND_FLAG_KEYS, FLAG_TARGETS_MAX, PAUSE_FLAGS, ROLLOUT_BUCKETS } from '../../../src/convex/flags/rules'
import { contentFile, read } from '../helpers'

// The docs contract (shared.ts says what it holds) for growth: the flags
// page.

describe('the flags page', () => {
  // The how-to restates the package's own flags, what a target list holds and
  // how fine a rollout is cut, and the refusal of a paused call: each is held
  // to the code that decides it.
  const page = read(contentFile('/docs/ship/operate/flags'))
  const kills = page.slice(page.indexOf('| Flag | While it is on |')).split('\n\n')[0]!.split('\n').slice(2)

  it('lists the package\'s own flags in their order', () => {
    expect(kills.map(row => row.match(/^\| `(\w+)` \|/)?.[1])).toEqual(BACKEND_FLAG_KEYS)
  })

  it('names each paused service and its reason as the refusal carries them', () => {
    expect(page).toContain(`(${Object.keys(PAUSE_FLAGS).map(service => `\`${service}\``).join(', ').replace(/, (?=[^,]*$)/, ' or ')})`)
    expect(page).toContain('the reason `<service>_paused`')
  })

  it('states the limits the code holds a target list and a rollout to', () => {
    expect(page).toContain(`Each list holds at most ${FLAG_TARGETS_MAX} entries`)
    expect(page).toContain(`from 0 to ${(ROLLOUT_BUCKETS - 1).toLocaleString('en-US')}`)
  })

  it('pins the scaffold\'s exports it names to the contract', () => {
    const line = page.match(/^export const \{ ([^}]+) \} = flags\.api$/m)?.[1]?.split(', ') ?? []
    expect(line).toEqual(expect.arrayContaining([...REQUIRED_FUNCTION_EXPORTS.flags]))
    expect(BACKEND_FILE_TEMPLATES['flags.ts']).toContain(`export const { ${line.join(', ')} } = flags.api`)
    expect(SENSITIVE_ACTIONS['flags:setFlag']?.recentSignIn).not.toBeNull()
  })
})
