import { readFileSync } from 'node:fs'
import { ConvexError } from 'convex/values'
import { describe, expect, it } from 'vitest'
import { roomRefusal } from '../../website/utils/room-refusal'

const backend = ['helper', 'library', 'script', 'writersRoom'].map(name => readFileSync(new URL(`../../website/backend/${name}.ts`, import.meta.url), 'utf8')).join('\n')

describe('the words of a refusal in the writers\' room', () => {
  it.each([
    ['passkey_required', 'forbidden', /signed in with a passkey/],
    ['too_long', 'invalid_input', /2,000 characters/],
    ['idea_length', 'invalid_input', /200 characters/],
    ['note_length', 'invalid_input', /5,000 characters/],
  ])('says %s itself, thrown by a call or kept by a composable', (reason, code, words) => {
    expect(backend).toContain(`'${reason}'`)
    expect(roomRefusal(new ConvexError({ code, reason }))).toMatch(words)
    expect(roomRefusal({ code, data: { reason }, message: 'English' })).toMatch(words)
  })

  it('leaves every other failure to the app', () => {
    for (const error of [new ConvexError({ code: 'forbidden', reason: 'bot_check' }), new Error('offline'), { code: 'quota_exceeded', data: {}, message: '' }, null, undefined]) {
      expect(roomRefusal(error)).toBeUndefined()
    }
  })
})
