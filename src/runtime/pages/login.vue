<script setup lang="ts">
import { watch } from 'vue'
import { navigateTo } from '#imports'
import { useAuthTitle } from '../auth/components/auth-form'
import PageFrame from '../shell/components/PageFrame.vue'
import type { LoginStep } from '../auth/composables/use-login-flow'
import { useReturnPath } from '../auth/composables/use-return-path'
import { useAuthSession } from '../auth/utils/auth-session'
import { isRecoverySession } from '../auth/utils/recovery-session'

/**
 * The ready-made sign-in page, registered by the module at `/login` (module
 * option `pages.login`). Renders `<AuthForm>`; after sign-in it returns the
 * visitor to the `?redirect=` path the page guard appended when it names a
 * page of this site other than this one, else to `redirects.afterSignIn`
 * (`/` by default): {@link useReturnPath}. The way there replaces this page
 * in the history, so Back never returns to a sign-in that is done.
 * Already-signed-in visitors are sent along immediately.
 */
defineOptions({ name: 'BackendLoginPage' })

const { isAuthenticated, isLoading, session } = useAuthSession()
// The same heading <AuthForm> renders (as the page's h1), as the document title.
const title = useAuthTitle()

const back = useReturnPath()
const destination = () => back.value

// One way out, taken once: the session watcher and the form's `signed-in` can
// both fire for the same sign-in.
let leaving = false
function leave(to: string): void {
  if (leaving) return
  leaving = true
  void navigateTo(to, { replace: true })
}

// A sign-in made with the form is the form's to finish: after a code it
// offers to save a passkey, and only its `signed-in` sends the visitor on.
let signingIn = false
const step = (value: LoginStep) => {
  signingIn = value !== 'choose'
}

// Signed in already (or the session resolves while the page is open, e.g.
// in another tab) — nothing to do here.
watch([isAuthenticated, isLoading], ([authed, loading]) => {
  // A session a recovery code opened saves its passkey here first: the form opens on it.
  if (!authed || loading || signingIn || isRecoverySession(session.value.data)) return
  leave(destination())
}, { immediate: true })
</script>

<template>
  <PageFrame
    page="login"
    family="auth"
    :title="title"
    :heading="false"
    noindex
  >
    <AuthForm
      @step-changed="step"
      @signed-in="leave(destination())"
    />
  </PageFrame>
</template>
