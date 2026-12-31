<script setup lang="ts">
import { computed, h, ref, watch } from 'vue'
import { busyAttributes } from '../../../core/a11y'
import type { BackendLabels, LabelOverrides } from '../../../core/composables/use-labels'
import { usePagePath } from '../../../core/composables/use-page-path'
import type { BackendError } from '../../../core/utils/backend-error'
import { useOutcomeFocus } from '../../../core/utils/focus-return'
import { VNodes } from '../../../core/utils/vnodes'
import { useConnectApp } from '../../composables/use-connect-app'
import { useAuthSession } from '../../utils/auth-session'

/**
 * Where a person allows an AI assistant to use the app for them, or refuses
 * it. An assistant such as Claude or ChatGPT opens the page it sits on. It
 * says who asks and whether a site proves that name, which account and
 * workspace it would work in, what it may do, and where the answer goes.
 * The person turns off the permissions they won't give, then presses Allow
 * or Don't allow, and the browser goes back to the assistant. To write your
 * own markup, use `useConnectApp`.
 *
 * The module registers a ready-made page that renders this component (module
 * option `pages.connect`), in an app whose backend has `agents`. Style it by
 * its `data-connect` attributes. Allowing takes a sign-in from the last ten
 * minutes: with an older one, `<ReauthenticateDialog>` (rendered here) asks
 * the person to confirm it's them.
 *
 * @example
 * ```vue
 * <ConnectApp @allowed="track('assistant_connected')" />
 * ```
 */
defineOptions({ name: 'ConnectApp' })

const props = withDefaults(defineProps<{
  /** The request, as the query of the link the assistant opened. Default: the current URL's. */
  query?: string
  /** Copy for this component, over `appConfig.backend.labels.connect` and the translations. */
  labels?: LabelOverrides<BackendLabels['connect']>
}>(), { query: undefined, labels: undefined })

const emit = defineEmits({
  allowed: () => true,
  declined: () => true,
  error: (_error: BackendError) => true,
})

const view = useConnectApp({ query: () => props.query, labels: () => props.labels })
const { state, app, redirect, permissions, granted, isWithheld, workspaces, workspaceId, answering, refusal, errorText } = view
const { t, rich } = view.labels
const { user } = useAuthSession()
const manage = usePagePath('connectedApps')
const workspaceName = computed(() => workspaces.value.find(({ id }) => id === workspaceId.value)?.name ?? '')

const email = computed(() => (user.value as { email?: string } | null | undefined)?.email ?? '')
/** A sentence with the assistant's own name set apart from the page's words: it could read like one of them. */
const named = (key: 'asks' | 'allowed' | 'declined' | 'returned') => rich(key, { app: h('strong', app.value?.name ?? '') })

// Every failure, of the check and of an answer, is handed to the app once.
watch(view.error, (failure) => {
  if (failure) emit('error', failure)
})

/** Answer for the person: the outcome is on screen, and handed to the app. */
async function run(action: 'allow' | 'deny'): Promise<void> {
  if (!await view[action]().catch(() => false)) return
  if (action === 'allow') emit('allowed')
  else emit('declined')
}

// The answer takes the buttons away: focus moves to the sentence that says it.
const root = ref<HTMLElement | null>(null)
const note = ref<HTMLElement | null>(null)
const { remember } = useOutcomeFocus(root, note, () => state.value === 'allowed' || state.value === 'declined' || state.value === 'error')
</script>

<template>
  <div
    ref="root"
    data-backend
    data-connect="root"
    :data-state="state"
    :aria-busy="state === 'loading' || answering !== null || undefined"
    @click.capture="remember"
  >
    <p
      v-if="state === 'loading'"
      data-connect="note"
      role="status"
      aria-live="polite"
    >
      {{ t('loading') }}
    </p>
    <form
      v-else-if="state === 'ask'"
      data-connect="form"
      @submit.prevent="run('allow')"
    >
      <p data-connect="lead">
        <VNodes :nodes="named('asks')" />
      </p>
      <p
        data-connect="origin"
        :data-tone="app?.host ? 'ok' : 'warn'"
      >
        {{ app?.host ? t('proven', { host: app.host }) : t('unproven') }}
      </p>
      <p
        v-if="email"
        data-connect="account"
      >
        {{ t('signedInAs', { email }) }}
      </p>
      <label
        v-if="workspaces.length > 1"
        data-connect="workspace"
      >
        {{ t('workspace') }}
        <select
          v-model="workspaceId"
          data-connect="workspace-select"
        >
          <option
            v-for="workspace in workspaces"
            :key="workspace.id"
            data-connect="workspace-option"
            :value="workspace.id"
          >
            {{ workspace.name }}
          </option>
        </select>
      </label>
      <p
        v-else
        data-connect="workspace"
      >
        {{ t('onlyWorkspace', { workspace: workspaceName }) }}
      </p>
      <fieldset
        v-if="permissions.length > 0"
        data-connect="permissions"
      >
        <legend data-connect="permissions-title">
          {{ t('permissions') }}
        </legend>
        <label
          v-for="permission in permissions"
          :key="permission.name"
          data-connect="permission"
        >
          <input
            v-model="granted"
            data-connect="permission-input"
            type="checkbox"
            :value="permission.name"
          >
          {{ permission.label }}
        </label>
        <p data-connect="hint">
          {{ t('permissionsHint') }}
        </p>
      </fieldset>
      <p
        v-else
        data-connect="permissions"
      >
        {{ t('noPermissions') }}
      </p>
      <p
        v-if="isWithheld"
        data-connect="withheld"
      >
        {{ t('withheld', { workspace: workspaceName }) }}
      </p>
      <p data-connect="destination">
        {{ redirect?.local ? t('answersToDevice') : t('answersTo', { host: redirect?.host ?? '' }) }}
      </p>
      <div data-connect="actions">
        <button
          data-connect="deny"
          type="button"
          v-bind="busyAttributes(answering !== null)"
          @click="run('deny')"
        >
          {{ answering === 'deny' ? t('denying') : t('deny') }}
        </button>
        <button
          data-connect="allow"
          type="submit"
          v-bind="busyAttributes(answering !== null)"
        >
          {{ answering === 'allow' ? t('allowing') : t('allow') }}
        </button>
      </div>
    </form>
    <template v-else-if="state === 'returned'">
      <p
        data-connect="note"
        role="alert"
      >
        <VNodes :nodes="named('returned')" />
      </p>
      <button
        data-connect="back"
        type="button"
        @click="view.goBack()"
      >
        {{ t('goBack', { app: app?.name ?? '' }) }}
      </button>
    </template>
    <p
      v-else-if="refusal"
      data-connect="note"
      data-tone="error"
      role="alert"
    >
      {{ t(`refused.${refusal}`) }}
    </p>
    <template v-else-if="state === 'allowed' || state === 'declined'">
      <p
        ref="note"
        tabindex="-1"
        data-connect="note"
        role="status"
        aria-live="polite"
      >
        <VNodes :nodes="named(state)" />
      </p>
      <NuxtLink
        v-if="state === 'allowed' && manage"
        data-connect="manage"
        :to="manage"
      >
        {{ t('manage') }}
      </NuxtLink>
    </template>
    <p
      v-if="errorText"
      ref="note"
      tabindex="-1"
      data-connect="note"
      data-tone="error"
      role="alert"
    >
      {{ errorText }}
    </p>
    <ReauthenticateDialog />
  </div>
</template>

<style src="./ConnectApp.css"></style>
