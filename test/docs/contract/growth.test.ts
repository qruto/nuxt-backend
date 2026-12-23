import { describe, expect, it } from 'vitest'
import { REQUIRED_FUNCTION_EXPORTS } from '../../../src/contract'
import { SENSITIVE_ACTIONS } from '../../../src/convex/core/sensitive-actions'
import { BACKEND_FLAG_KEYS, MAX_FLAG_TARGETS, PAUSE_FLAGS, ROLLOUT_BUCKETS } from '../../../src/convex/flags/rules'
import { contentFile, read } from '../helpers'

// The docs contract (shared.ts says what it holds) for growth: the flags
// page.

describe('the flags page', () => {
  // The how-to restates the package's own flags, what a target list holds and
  // how fine a rollout is cut, and the refusal of a paused call: each is held
  // to the code that decides it.
  const page = read(contentFile('/docs/operate/flags'))
  const kills = page.slice(page.indexOf('| Flag | While it is on |')).split('\n\n')[0]!.split('\n').slice(2)

  it('lists the package\'s own flags in their order', () => {
    expect(kills.map(row => row.match(/^\| `(\w+)` \|/)?.[1])).toEqual(BACKEND_FLAG_KEYS)
  })

  it('names each paused service and its reason as the refusal carries them', () => {
    expect(page).toContain(`(${Object.keys(PAUSE_FLAGS).map(service => `\`${service}\``).join(', ').replace(/, (?=[^,]*$)/, ' or ')})`)
    expect(page).toContain('the reason `<service>_paused`')
  })

  it('states the limits the code holds a target list and a rollout to', () => {
    expect(page).toContain(`Each list holds at most ${MAX_FLAG_TARGETS} entries`)
    expect(page).toContain(`from 0 to ${(ROLLOUT_BUCKETS - 1).toLocaleString('en-US')}`)
  })

  it('names the packaged functions behind the composables', () => {
    expect(page).toContain(`are ${REQUIRED_FUNCTION_EXPORTS.flags.map(name => `\`${name}\``).join(', ').replace(/, (?=[^,]*$)/, ' and ')}, under \`api.backend\``)
    expect(SENSITIVE_ACTIONS['backend:setFlag']?.recentSignIn).toBeGreaterThan(0)
  })
})
