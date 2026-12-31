import { mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as vue from 'vue'
import { websiteComponent } from '../helpers/website-sfc'

// The docs site's key as a keyboard and a screen reader meet it while its
// action runs (website/components/Key.vue): the focus stays on it, and a click
// or a submit does not start the action a second time.

const Key = websiteComponent('website/components/Key.vue', { computed: vue.computed })

afterEach(() => {
  document.body.innerHTML = ''
})

describe('a loading <Key>', () => {
  it('keeps the keyboard\'s focus when it starts loading', async () => {
    const wrapper = mount(Key, { attachTo: document.body, props: { loading: false }, slots: { default: () => 'Send' } })
    const button = wrapper.get('button').element as HTMLButtonElement
    button.focus()
    await wrapper.setProps({ loading: true })
    expect(button.disabled).toBe(false)
    expect(button.getAttribute('aria-disabled')).toBe('true')
    expect(document.activeElement).toBe(button)
  })

  it('swallows a click while loading, and passes one on again after', async () => {
    const onClick = vi.fn()
    const wrapper = mount(Key, { attachTo: document.body, props: { loading: true }, attrs: { onClick }, slots: { default: () => 'Send' } })
    await wrapper.get('button').trigger('click')
    expect(onClick).not.toHaveBeenCalled()
    await wrapper.setProps({ loading: false })
    await wrapper.get('button').trigger('click')
    expect(onClick).toHaveBeenCalledOnce()
  })

  it('does not submit its form while loading', async () => {
    const onSubmit = vi.fn((event: Event) => event.preventDefault())
    const form = mount(vue.defineComponent({
      setup: () => () => vue.h('form', { onSubmit }, [vue.h(Key, { type: 'submit', loading: true }, () => 'Send')]),
    }), { attachTo: document.body })
    ;(form.get('button').element as HTMLButtonElement).click()
    expect(onSubmit).not.toHaveBeenCalled()
  })

  it('is disabled, not focusable, when it is unavailable', () => {
    const wrapper = mount(Key, { props: { disabled: true }, slots: { default: () => 'Send' } })
    expect((wrapper.get('button').element as HTMLButtonElement).disabled).toBe(true)
    expect(wrapper.get('button').attributes('aria-disabled')).toBeUndefined()
  })
})
