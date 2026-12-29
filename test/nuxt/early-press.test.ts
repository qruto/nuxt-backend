import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h, nextTick } from 'vue'
import { useEarlyPress } from '../../website/composables/useEarlyPress'
import { EARLY_PRESS_SCRIPT } from '../../website/shared/early-press'

// A press on a control of the docs site's header that comes before the page is
// alive (website/shared/early-press.ts): the head's script writes it down, and
// the control answers it on mount.

const root = document.documentElement
const answer = vi.fn()
const Menu = defineComponent({
  setup() {
    const early = useEarlyPress('menu', answer)
    return () => h('button', { 'data-early': early.value }, 'Menu')
  },
})

/** The page as the server sent it, with the head's script already run. */
function drawn(html: string) {
  document.body.innerHTML = html
  return document.body.querySelector<HTMLElement>('[data-target]')!
}
new Function(EARLY_PRESS_SCRIPT)()

afterEach(() => {
  delete root.dataset.earlyPress
  document.body.innerHTML = ''
  answer.mockClear()
})

describe('a press before the page is alive', () => {
  it('is written down by the name of the control under it', () => {
    drawn('<button data-early="menu"><svg data-target></svg></button>').dispatchEvent(new MouseEvent('click', { bubbles: true }))
    expect(root.dataset.earlyPress).toBe('menu')
  })

  it('is not written down anywhere else on the page', () => {
    drawn('<a data-target>A link</a><button data-early="menu"></button>').click()
    expect(root.dataset.earlyPress).toBeUndefined()
  })

  it('is answered once, by its own control, when that one mounts', async () => {
    root.dataset.earlyPress = 'menu'
    const first = await mountSuspended(Menu)
    expect(answer).toHaveBeenCalledTimes(1)
    expect(root.dataset.earlyPress).toBeUndefined()

    first.unmount()
    await mountSuspended(Menu)
    expect(answer).toHaveBeenCalledTimes(1)
  })

  it('is left alone by any other control', async () => {
    root.dataset.earlyPress = 'search'
    await mountSuspended(Menu)
    expect(answer).not.toHaveBeenCalled()
    expect(root.dataset.earlyPress).toBe('search')
  })

  it('stops being written down once the control has its own listener', async () => {
    const menu = await mountSuspended(Menu)
    await nextTick()
    expect(menu.attributes('data-early')).toBeUndefined()
  })
})

describe('the header', () => {
  const website = (file: string) => readFileSync(join(process.cwd(), 'website/components', file), 'utf8')

  it.each([
    ['PmMenu.vue', 'package-manager'],
    ['SearchField.vue', 'search'],
    ['app/AppHeaderVersion.vue', 'release'],
    ['app/AppHeader.vue', 'menu'],
  ])('answers an early press on %s', (file, name) => {
    const source = website(file)
    expect(source).toContain(`useEarlyPress('${name}'`)
    expect(source).toContain(':data-early="early"')
  })
})
