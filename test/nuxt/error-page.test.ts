import { describe, expect, it } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { defineComponent, h } from 'vue'
import { createError } from '#app'
import ErrorPage from '../../src/runtime/shell/components/ErrorPage.vue'

// The error page renders `<AccessDenied>` by name for a 403, as an app's
// own components resolve: an app that has its own `<AccessDenied>` sees it
// there. In an app, Nuxt turns `<LazyAccessDenied>` into a lazy import of
// the registered component; here the name is registered for the mount.

const OwnAccessDenied = defineComponent({
  props: { error: { type: Object, required: true } },
  setup: props => () => h('p', { 'data-own': 'access-denied' }, String((props.error as { status?: number }).status)),
})

describe('the error page', () => {
  it('renders the app\'s own <AccessDenied> for a 403, inside the page\'s main landmark', async () => {
    const wrapper = await mountSuspended(ErrorPage, {
      props: { error: createError({ status: 403, statusText: 'Forbidden' }) },
      global: { components: { LazyAccessDenied: OwnAccessDenied } },
    })
    expect(wrapper.find('main [data-own="access-denied"]').text()).toBe('403')
  })

  it('leaves any other error to Nuxt\'s own page', async () => {
    const wrapper = await mountSuspended(ErrorPage, {
      props: { error: createError({ status: 500, statusText: 'Server Error' }) },
      global: { components: { LazyAccessDenied: OwnAccessDenied } },
    })
    expect(wrapper.find('[data-own]').exists()).toBe(false)
    expect(wrapper.find('main').exists()).toBe(false)
  })
})
