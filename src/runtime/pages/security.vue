<script setup lang="ts">
import PageFrame from '../shell/components/PageFrame.vue'
import { useSignedOutLanding } from '../auth/utils/sign-out'
import { useLabels } from '../core/composables/use-labels'
import { usePagePath } from '../core/composables/use-page-path'

/**
 * The ready-made security page, registered by the module at `/security`
 * (module option `pages.security`) behind the page guard: passkeys,
 * sessions, the account's data export and its deletion, then the account's
 * recent activity. Signing out goes to the sign-in page, with no
 * `?redirect=`: the next person to sign in on this browser is sent nowhere
 * private of the last one's. A scheduled deletion keeps the person here,
 * signed in, with the way to keep the account. An app whose backend has
 * `agents` links to the connected apps from here. The heading and document
 * title are the `security.title` label.
 */
defineOptions({ name: 'BackendSecurityPage' })
const { t } = useLabels('security')
const { t: shell } = useLabels('shell')
const signedOut = useSignedOutLanding(shell)
const connectedApps = usePagePath('connectedApps')
</script>

<template>
  <PageFrame
    page="security"
    family="security"
    :title="t('title')"
  >
    <SecuritySettings @signed-out="signedOut" />
    <p
      v-if="connectedApps"
      data-security="connected-apps"
    >
      <NuxtLink :to="connectedApps">
        {{ t('connectedApps') }}
      </NuxtLink>
    </p>
    <AccountData />
    <AuditLog :limit="10" />
  </PageFrame>
</template>
