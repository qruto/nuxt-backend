<script setup lang="ts">
import { computed, nextTick } from 'vue'
import { busyAttributes } from '../../../core/a11y'
import { valueLabel } from '../../../core/composables/use-labels'
import type { Passkey } from '../../composables/use-passkeys'
import type { SecurityPasskeysProps } from '../../../parts'
import { returnFocus } from '../../../core/utils/focus-return'
import { VNodes } from '../../../core/utils/vnodes'
import { injectSecuritySettingsContext } from './security-settings'

/**
 * `<SecuritySettings>`'s passkeys: the list, with rename and remove on each,
 * the button that adds one, and passkey-only: the switch (once the account
 * has a passkey), a new recovery code while it is on, and the code a switch
 * answered, shown once.
 */
defineOptions({ name: 'SecurityPasskeys' })
const props = defineProps<SecurityPasskeysProps>()
const view = injectSecuritySettingsContext('SecurityPasskeys')
const { t, errorMessage } = view.labels
const { editName } = view

const meta = (row: Passkey) => [row.deviceType ? valueLabel(view.labels, 'security', 'deviceTypes', row.deviceType) : null, view.date(row.createdAt)].filter(Boolean).join(' · ')
// A list that failed to load says why, never "no passkeys". An action's
// failure on a list that is there shows in the message region.
const failed = computed(() => (props.passkeys.passkeys.value === undefined ? props.passkeys.error.value : null))

/** Leave the name as it was: the field goes, and focus returns to the row's Rename. */
async function cancelRename(event: Event) {
  const item = (event.currentTarget as HTMLElement).closest('li')
  view.editing.value = null
  await nextTick()
  returnFocus(item?.querySelector<HTMLElement>('[data-security="rename"]'))
}
function keydown(event: KeyboardEvent, row: Passkey) {
  if (event.key === 'Enter') {
    event.preventDefault()
    void view.saveRename(row)
  }
  if (event.key === 'Escape') void cancelRename(event)
}
</script>

<template>
  <section
    data-security="section-passkeys"
    tabindex="-1"
    :aria-busy="passkeys.isLoading.value || undefined"
  >
    <h2 data-security="section-title">
      {{ t('passkeys') }}
    </h2>
    <p
      v-if="passkeys.isLoading.value"
      data-security="passkeys-loading"
      role="status"
      aria-live="polite"
    >
      {{ t('passkeysLoading') }}
    </p>
    <p
      v-if="failed"
      data-security="passkeys-error"
      role="alert"
    >
      {{ errorMessage(failed) }}
    </p>
    <p
      v-if="passkeys.passkeys.value?.length === 0"
      data-security="passkeys-empty"
    >
      {{ t('passkeysEmpty') }}
    </p>
    <ul
      v-else-if="passkeys.passkeys.value"
      data-security="passkey-list"
    >
      <template
        v-for="row in passkeys.passkeys.value"
        :key="row.id"
      >
        <VNodes
          v-if="view.slots.passkey"
          :nodes="view.slots.passkey({ ...view.context.value, entry: row }) as never"
        />
        <!-- Each button's accessible name says which passkey it acts on: a list of identical "Remove" buttons is no help read out of context. -->
        <li
          v-else
          data-security="passkey"
          :data-editing="view.editing.value === row.id || undefined"
        >
          <!-- The field replaces the name it edits, so there is no room for a visible label in the row: it is named for assistive tech. -->
          <input
            v-if="view.editing.value === row.id"
            v-model="editName"
            data-security="input-passkey-name"
            type="text"
            :aria-label="t('passkeyName')"
            @keydown="keydown($event, row)"
          >
          <span
            v-else
            data-security="passkey-name"
          >{{ view.passkeyName(row) }}</span>
          <span data-security="passkey-meta">{{ meta(row) }}</span>
          <button
            v-if="view.editing.value === row.id"
            data-security="rename"
            type="button"
            v-bind="busyAttributes(view.busy(`passkey:rename:${row.id}`))"
            :aria-label="view.busy(`passkey:rename:${row.id}`) ? undefined : t('saveNamed', { name: view.passkeyName(row) })"
            @click="view.saveRename(row)"
          >
            {{ view.busy(`passkey:rename:${row.id}`) ? t('saving') : t('save') }}
          </button>
          <button
            v-if="view.editing.value === row.id"
            data-security="rename-cancel"
            type="button"
            @click="cancelRename"
          >
            {{ t('cancelRename') }}
          </button>
          <button
            v-if="view.editing.value !== row.id"
            data-security="rename"
            type="button"
            :aria-label="t('renameNamed', { name: view.passkeyName(row) })"
            @click="view.startRename(row)"
          >
            {{ t('rename') }}
          </button>
          <button
            data-security="remove"
            type="button"
            v-bind="busyAttributes(view.busy(`passkey:remove:${row.id}`))"
            :aria-label="view.busy(`passkey:remove:${row.id}`) ? undefined : t('removeNamed', { name: view.passkeyName(row) })"
            @click="view.removePasskey(row)"
          >
            {{ view.busy(`passkey:remove:${row.id}`) ? t('removing') : t('remove') }}
          </button>
        </li>
      </template>
    </ul>
    <button
      data-security="add-passkey"
      type="button"
      v-bind="busyAttributes(view.busy('passkey:add'))"
      @click="view.addPasskey()"
    >
      {{ view.busy('passkey:add') ? t('addingPasskey') : t('addPasskey') }}
    </button>
    <div
      v-if="passkeys.passkeyOnly.value || passkeys.passkeys.value?.length"
      data-security="passkey-only"
      :data-state="passkeys.passkeyOnly.value ? 'on' : 'off'"
    >
      <p data-security="passkey-only-hint">
        {{ t('passkeyOnlyHint') }}
      </p>
      <button
        v-if="passkeys.passkeyOnly.value"
        data-security="passkey-only-off"
        type="button"
        v-bind="busyAttributes(view.busy('passkey-only'))"
        @click="view.setPasskeyOnly(false)"
      >
        {{ t('passkeyOnlyOff') }}
      </button>
      <button
        v-else
        data-security="passkey-only-on"
        type="button"
        v-bind="busyAttributes(view.busy('passkey-only'))"
        @click="view.setPasskeyOnly(true)"
      >
        {{ t('passkeyOnly') }}
      </button>
      <button
        v-if="passkeys.passkeyOnly.value"
        data-security="recovery-code-new"
        type="button"
        v-bind="busyAttributes(view.busy('passkey-only'))"
        @click="view.setPasskeyOnly(true)"
      >
        {{ t('newRecoveryCodeAction') }}
      </button>
      <p
        v-if="view.recoveryCode.value"
        data-security="recovery-code"
        role="status"
      >
        {{ t('recoveryCode', { code: view.recoveryCode.value }) }}
      </p>
    </div>
  </section>
</template>

<style src="./SecurityPasskeys.css"></style>
