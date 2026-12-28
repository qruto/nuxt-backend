// @vitest-environment happy-dom
import { readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { KEY_SOUNDS, SLOT, soundingPart, takeAt, TAKES, type KeySound } from '../../website/shared/key-sounds'

// Which part of the site makes which sound (website/design.md §11, Sound).

const soundOf = (html: string, target = '#pressed') => {
  document.body.innerHTML = html
  return soundingPart(document.querySelector(target))?.sound
}

describe('the sound of a part', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
  })

  it.each<[string, string, KeySound]>([
    ['a key, pressed on its icon', '<button class="k"><svg id="pressed"></svg></button>', 'key'],
    ['the main key, which is a link', '<a id="pressed" class="k k-go" href="/docs">Get started</a>', 'main'],
    ['a small key', '<button id="pressed" class="k k-xs">Send</button>', 'small'],
    ['a small key that is the main one', '<button id="pressed" class="k k-xs k-go">Allow</button>', 'small'],
    ['a copy key', '<button id="pressed" class="k" aria-label="Copy the install command"></button>', 'small'],
    ['the copy button of a code block', '<button id="pressed" aria-label="Copy code to clipboard"></button>', 'small'],
    ['a tab', '<button id="pressed" role="tab">New app</button>', 'small'],
    ['one choice of a few', '<label id="pressed"><input type="radio">Setup</label>', 'small'],
    ['a switch going on, by its label', '<label id="pressed" class="k"><input type="checkbox" role="switch">Sign-ups</label>', 'on'],
    ['a switch going off, by its label', '<label id="pressed" class="k"><input type="checkbox" role="switch" checked>Sign-ups</label>', 'off'],
    ['a switch that is a button', '<button id="pressed" role="switch" aria-checked="true"></button>', 'off'],
  ])('%s', (_name, html, sound) => {
    expect(soundOf(html)).toBe(sound)
  })

  it.each([
    ['a link in a text', '<p><a id="pressed" href="/docs">the docs</a></p>'],
    ['a place in the header, which is lettering', '<a id="pressed" class="k k-nav k-flat" href="/docs">Docs</a>'],
    ['a field', '<input id="pressed" type="search">'],
    ['a disabled key', '<button id="pressed" class="k" disabled>Send</button>'],
    ['a busy key', '<button id="pressed" class="k" aria-disabled="true">Send</button>'],
    ['a disabled switch', '<label id="pressed" class="k"><input type="checkbox" role="switch" disabled>AI</label>'],
  ])('%s is silent', (_name, html) => {
    expect(soundOf(html)).toBeUndefined()
  })

  it('is nothing for what is not an element', () => {
    expect(soundingPart(document)).toBeUndefined()
    expect(soundingPart(null)).toBeUndefined()
  })
})

describe('the file of the sounds', () => {
  const file = join(import.meta.dirname, '../../website/public/sounds/keys.mp3')

  it('gives every take a place of its own', () => {
    const starts = Object.keys(KEY_SOUNDS).flatMap(sound => Array.from({ length: TAKES }, (_, take) => [takeAt(sound as KeySound, take, 'down'), takeAt(sound as KeySound, take, 'up')]).flat())
    starts.forEach((start, i) => expect(start).toBeCloseTo(i * SLOT.length + SLOT.lead))
    expect(SLOT.lead + SLOT.played).toBeLessThan(SLOT.length)
  })

  it('is small, and carries the license of its recordings', () => {
    expect(statSync(file).size).toBeLessThan(60_000)
    const license = readFileSync(join(file, '../LICENSE.txt'), 'utf8')
    expect(license).toContain('MIT License')
    expect(license).toContain('Josh Comeau')
  })
})
