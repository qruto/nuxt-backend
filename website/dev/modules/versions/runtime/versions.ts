import { computed, createApp } from 'vue'
import { defineNuxtPlugin, useCookie, useHead, useRoute, useState } from '#imports'
import { cleanPicks, formatPicks, parsePicks, VERSIONS_ROUTE } from './registry'
import VersionsDock from './VersionsDock.vue'

/**
 * What is picked: from the address (`?versions=…`, which a phone can open),
 * else from the last visit (a cookie, so the server renders it too), else
 * the site as it ships.
 */
export default defineNuxtPlugin((nuxtApp) => {
  const query = useRoute().query.versions
  const last = useCookie<string | undefined>('versions', { maxAge: 60 * 60 * 24 * 30, sameSite: 'lax' })
  const picks = useState('versions', () => parsePicks(typeof query === 'string' ? query : last.value ?? ''))
  useHead({ htmlAttrs: computed(() => Object.fromEntries(Object.entries(picks.value).map(([id, version]) => [`data-v-${id}`, version]))) as never })
  if (import.meta.server) return

  function pick(next: Record<string, string>) {
    picks.value = cleanPicks({ ...picks.value, ...next })
    last.value = formatPicks(picks.value)
    // Past the router: the address changes and the page stays as it is.
    const url = new URL(location.href)
    url.searchParams.set('versions', formatPicks(picks.value))
    history.replaceState(history.state, '', url)
  }
  const save = () => $fetch(VERSIONS_ROUTE, { method: 'POST', body: picks.value })

  // An app of its own, beside the page's: on every page, whatever its layout.
  nuxtApp.hook('app:mounted', () => {
    createApp(VersionsDock, { picks, onPick: pick, save }).mount(document.body.appendChild(document.createElement('div')))
  })
})
