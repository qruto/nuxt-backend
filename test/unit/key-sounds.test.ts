// @vitest-environment happy-dom
import { readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { KEY_SOUNDS, SLOT, soundingPart, takeAt, TAKES, type KeySound } from '../../website/shared/key-sounds'

// Which part of the site makes which sound (website/design.md §10, Sound).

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
    ['a tab', '<button id="pressed" role="tab">New app</button>', 'choice'],
    ['one choice of a few', '<label id="pressed"><input type="radio">Setup</label>', 'choice'],
    ['one choice of a few, by its input', '<label><input id="pressed" type="radio">Setup</label>', 'choice'],
    ['one key of a few, held down', '<button id="pressed" class="k k-xs" aria-pressed="true">Yes</button>', 'choice'],
    ['a package manager of the drawer', '<button id="pressed" class="k k-xs" role="radio">pnpm</button>', 'choice'],
    ['a key that opens a menu', '<button id="pressed" class="k k-xs" aria-haspopup="menu" aria-expanded="false">More</button>', 'open'],
    ['the header\'s release, which opens a menu', '<button id="pressed" class="k k-nav k-flat" aria-haspopup="menu">v1</button>', 'open'],
    ['a group of the sidebar', '<button aria-expanded="true"><span id="pressed">Reference</span></button>', 'open'],
    ['the shade around an open menu, which closes it', '<div id="pressed" data-slot="overlay"></div>', 'open'],
    ['an item of a menu', '<div role="menu"><div id="pressed" role="menuitem">Copy link</div></div>', 'pick'],
    ['an item of a menu that is a link', '<a id="pressed" role="menuitem" href="/x">Changelog</a>', 'pick'],
    ['one of the items of a menu', '<div id="pressed" role="menuitemradio">pnpm</div>', 'pick'],
    ['a result of the search', '<a role="option" href="/x"><span id="pressed">Quickstart</span></a>', 'pick'],
    ['a link in a text', '<p><a id="pressed" href="/docs">the docs</a></p>', 'link'],
    ['a place in the header, which is lettering', '<a id="pressed" class="k k-nav k-flat" href="/docs">Docs</a>', 'link'],
    ['a button with no body', '<button id="pressed">Close</button>', 'link'],
    ['a switch going on, by its label', '<label id="pressed" class="k"><input type="checkbox" role="switch">Sign-ups</label>', 'on'],
    ['a switch going off, by its label', '<label id="pressed" class="k"><input type="checkbox" role="switch" checked>Sign-ups</label>', 'off'],
    ['a switch that is a button', '<button id="pressed" role="switch" aria-checked="true"></button>', 'off'],
  ])('%s', (_name, html, sound) => {
    expect(soundOf(html)).toBe(sound)
  })

  it.each([
    ['a text', '<p id="pressed">The docs</p>'],
    ['a field', '<input id="pressed" type="search">'],
    ['a disabled item of a menu', '<div id="pressed" role="menuitem" aria-disabled="true">Copy link</div>'],
    ['a disabled key', '<button id="pressed" class="k" disabled>Send</button>'],
    ['a busy key', '<button id="pressed" class="k" aria-disabled="true">Send</button>'],
    ['a disabled switch', '<label id="pressed" class="k"><input type="checkbox" role="switch" disabled>AI</label>'],
    ['the copy button of a code block, under its tick', '<button id="pressed" aria-label="Copy code"><span class="i-lucide:copy-check"></span></button>'],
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
    expect(statSync(file).size).toBeLessThan(100_000)
    const license = readFileSync(join(file, '../LICENSE.txt'), 'utf8')
    expect(license).toContain('MIT License')
    expect(license).toContain('Josh Comeau')
  })
})
