<script setup lang="ts">
import { busyAttributes } from '../../core/a11y'
import type { ReauthenticateTwoFactorProps } from '../../parts'
import { codeState, injectReauthenticateDialogContext } from './reauthenticate'

/**
 * `<ReauthenticateDialog>`'s step after an emailed code, for an account with
 * an authenticator app: the app's six-digit code, or one of the backup codes.
 */
defineOptions({ name: 'ReauthenticateTwoFactor' })
defineProps<ReauthenticateTwoFactorProps>()
const view = injectReauthenticateDialogContext('ReauthenticateTwoFactor')
const { t } = view.labels
</script>

<template>
  <form
    data-reauthenticate="step-two-factor"
    @submit.prevent="view.byPerson(flow.verifyTwoFactor)()"
  >
    <p
      :id="view.sentId"
      data-reauthenticate="two-factor-note"
    >
      {{ flow.withBackupCode.value ? t('twoFactorBackupIntro') : t('twoFactorIntro') }}
    </p>
    <label data-reauthenticate="label-two-factor-code">
      {{ flow.withBackupCode.value ? t('twoFactorBackupCode') : t('twoFactorCode') }}
      <input
        v-model="flow.twoFactorCode.value"
        data-reauthenticate="input-two-factor-code"
        type="text"
        :inputmode="flow.withBackupCode.value ? 'text' : 'numeric'"
        :autocomplete="flow.withBackupCode.value ? 'off' : 'one-time-code'"
        :pattern="flow.withBackupCode.value ? undefined : '[0-9 ]*'"
        :maxlength="flow.withBackupCode.value ? 32 : 7"
        spellcheck="false"
        required
        v-bind="codeState(flow, view, 'twoFactorCode')"
      >
    </label>
    <button
      data-reauthenticate="verify"
      type="submit"
      v-bind="busyAttributes(flow.isPending.value)"
    >
      {{ flow.isPending.value ? t('verifying') : t('verify') }}
    </button>
    <button
      data-reauthenticate="two-factor-switch"
      type="button"
      v-bind="busyAttributes(flow.isPending.value)"
      @click="view.byPerson(() => { flow.withBackupCode.value = !flow.withBackupCode.value })()"
    >
      {{ flow.withBackupCode.value ? t('twoFactorUseApp') : t('twoFactorUseBackup') }}
    </button>
    <button
      data-reauthenticate="back"
      type="button"
      v-bind="busyAttributes(flow.isPending.value)"
      @click="view.byPerson(flow.back)()"
    >
      {{ t('back') }}
    </button>
  </form>
</template>

<style src="./ReauthenticateTwoFactor.css"></style>
