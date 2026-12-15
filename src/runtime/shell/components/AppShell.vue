<script setup lang="ts">
import { computed, provide, resolveComponent } from 'vue'
import { useRuntimeConfig } from '#imports'
import { useAppShell } from '../composables/use-app-shell'
import { useShellReauthentication } from '../../auth/utils/reauthentication'
import type { LabelGroupOverrides } from '../../core/composables/use-labels'
import { type AppShellSlots, IN_APP_SHELL } from './app-shell'

/**
 * The frame of a signed-in app, for your layout: a header with your brand
 * and links, the workspace switcher, the notification bell and the account
 * menu, then the app-wide notices, then your page in the `<main>` landmark,
 * with the consent dialog and the connection status closing it, and the
 * "Confirm it's you" dialog of a sensitive action once one needs it. Signed out
 * it shows your brand, your links and a sign-in link. The menus are
 * disclosures on the browser's native popover, placed with CSS anchor
 * positioning. The packaged pages inside it leave the header, the notices
 * and the landmark to the shell. The logic is `useAppShell`.
 *
 * @example
 * ```vue
 * <AppShell>
 *   <template #brand><NuxtLink to="/">Panels</NuxtLink></template>
 *   <template #nav><NuxtLink to="/strips">Strips</NuxtLink></template>
 *   <slot />
 * </AppShell>
 * ```
 */
defineOptions({ name: 'AppShell' })

const props = withDefaults(defineProps<{
  /** Show the workspace switcher. Turn it off in an app whose people never share a workspace. Read when the shell is set up. */
  switcher?: boolean
  /** Copy for the shell, over `appConfig.backend.labels.shell` and the translations. */
  labels?: LabelGroupOverrides<'shell'>
}>(), { switcher: true, labels: undefined })

defineEmits({})
const slots = defineSlots<AppShellSlots>()
const hasNav = computed(() => Boolean(slots.nav))

provide(IN_APP_SHELL, true)

const shell = useAppShell({ switcher: () => props.switcher, labels: () => props.labels })
const { t } = shell.labels

// The bell is the package's `<NotificationInbox>` once the app has a backend,
// which notifications come with: the module publishes the capabilities it
// detected, so an app without one renders no bell and resolves nothing.
const registered = (useRuntimeConfig().public.backend as { capabilities?: { notifications?: boolean } } | undefined)?.capabilities?.notifications === true
const inbox = registered ? resolveComponent('NotificationInbox') : null

// Loaded the first time an action needs it, on a page that mounts none of its own.
const confirms = useShellReauthentication()

const state = computed(() => (shell.isLoading.value ? 'loading' : 'ready'))
</script>

<template>
  <div
    data-shell="root"
    :data-state="state"
    :data-auth="shell.isSignedIn.value ? 'signed-in' : 'signed-out'"
    :aria-busy="shell.isLoading.value ? 'true' : undefined"
  >
    <a
      data-backend
      data-shell="skip"
      :href="`#${shell.mainId}`"
    >{{ t('skip') }}</a>
    <header data-shell="header">
      <div data-shell="brand">
        <slot name="brand" />
      </div>
      <nav
        v-if="hasNav"
        data-shell="nav"
        :aria-label="t('navigation')"
      >
        <slot name="nav" />
      </nav>
      <div data-shell="end">
        <slot name="actions" />
        <template v-if="shell.isSignedIn.value">
          <WorkspaceSwitcher
            v-if="shell.switcher"
            :shell="shell"
          />
          <component
            :is="inbox"
            v-if="inbox && typeof inbox !== 'string'"
          />
          <AccountMenu :shell="shell" />
        </template>
        <NuxtLink
          v-else-if="!shell.isLoading.value && shell.login.value"
          data-backend
          data-shell="sign-in"
          :to="shell.login.value"
        >
          {{ t('signIn') }}
        </NuxtLink>
      </div>
    </header>
    <p
      data-backend
      role="status"
      aria-live="polite"
      data-shell="status"
    >
      {{ shell.isLoading.value ? t('loading') : '' }}
    </p>
    <BackendNotices />
    <main
      :id="shell.mainId"
      data-shell="main"
      tabindex="-1"
    >
      <slot />
      <!-- A required consent waits behind a dialog on every page: the dialog is modal, so it sits anywhere in the page. -->
      <ConsentPrompt />
      <LazyReauthenticateDialog v-if="confirms" />
      <div
        data-shell="status-region"
        data-backend-region="status"
      >
        <ConnectionStatus />
      </div>
    </main>
  </div>
</template>

<style src="./AppShell.css"></style>
