<script setup lang="ts">
import { computed, nextTick, ref, useId } from 'vue'
import type { AccountExport } from '../../composables/use-account'
import { useAccountData } from '../../composables/use-account-data'
import type { BackendLabels, LabelOverrides } from '../../../core/composables/use-labels'
import { useAuthSession } from '../../utils/auth-session'
import { type AccountDataSection, type AccountDataSlotContext, type AccountDataSlots, provideAccountDataContext } from './account-data'
import { type BackendError, failureOf } from '../../../core/utils/backend-error'

/**
 * The account's data rights: download everything the app keeps of the
 * account in one file, and delete the account, once the person typed their
 * address to confirm it. The deletion waits out a grace period: the section
 * then shows the date and a button that keeps the account. An action that
 * takes a recent sign-in asks for one through `<ReauthenticateDialog>`
 * (rendered here), then runs again.
 * The logic is `useAccountData`, so markup of your own can do the same,
 * beside a `<ReauthenticateDialog>` of its own for the deletion's recent
 * sign-in.
 *
 * Markup on `data-account` hooks, built from parts (`AccountExport`,
 * `AccountDeletion`); replace any region through its slot, each receiving
 * {@link AccountDataSlotContext}. An administrator acting as the account
 * sees a note instead of either control: neither is theirs to use.
 *
 * @example
 * ```vue
 * <AccountData @scheduled="navigateTo('/')" />
 * ```
 */
defineOptions({ name: 'AccountData' })

const props = withDefaults(defineProps<{
  /** The sections to show, in order. Default both. */
  sections?: AccountDataSection[]
  /** Copy for this component, over `appConfig.backend.labels.account` and the translations. */
  labels?: LabelOverrides<BackendLabels['account']>
}>(), { sections: () => ['export', 'delete'], labels: undefined })

const emit = defineEmits({
  exported: (_export: AccountExport) => true,
  /** The deletion was scheduled: it runs at `deletesAt` unless the account is kept. */
  scheduled: () => true,
  /** The account was kept: the scheduled deletion is cancelled. */
  kept: () => true,
  error: (_error: BackendError) => true,
})
defineSlots<AccountDataSlots>()

const auth = useAuthSession()
const data = useAccountData({ labels: () => props.labels })
const { account, typed, status } = data
const { t } = data.labels
const id = useId()
const link = ref<HTMLAnchorElement | null>(null)
// The template reads these as it did: which action runs, and why the last failed.
const pending = data.pendingAction
const failure = data.errorText

/** Run an action for the person: its failure is on screen, and handed to the app. */
async function settle<T>(action: () => Promise<T>): Promise<T | undefined> {
  try {
    return await action()
  }
  catch (error) {
    emit('error', failureOf(error))
    return undefined
  }
}

const exportData = async () => {
  const made = await settle(data.exportData)
  if (!made) return
  emit('exported', made)
  // The link the person came for, once it renders.
  await nextTick()
  link.value?.focus()
}
const deleteAccount = async () => {
  if (await settle(data.deleteAccount)) emit('scheduled')
}
const keepAccount = async () => {
  if (await settle(data.keepAccount)) emit('kept')
}

const context = computed<AccountDataSlotContext>(() => ({
  account,
  latestExport: data.latestExport.value ?? null,
  deletion: data.deletion.value ?? null,
  typed: typed.value,
  confirmed: data.isConfirmed.value,
  isPending: data.isPending.value,
  pendingAction: pending.value,
  error: failure.value,
  exportData,
  deleteAccount,
  keepAccount,
}))

provideAccountDataContext({ labels: data.labels, context, id, typed, mismatched: data.isMismatched, link })

// In the template: An administrator's visit: neither control is theirs.
</script>

<template>
  <div
    v-if="auth.isImpersonating.value"
    data-backend
    data-account="root"
  >
    <p data-account="refused">
      {{ t('impersonating') }}
    </p>
  </div>
  <div
    v-else
    data-backend
    data-account="root"
    :aria-busy="pending !== null || account.isLoading.value ? 'true' : undefined"
  >
    <template
      v-for="section in sections"
      :key="section"
    >
      <slot
        v-if="section === 'export'"
        name="export"
        v-bind="context"
      >
        <AccountExport :account="account" />
      </slot>
      <slot
        v-else-if="section === 'delete'"
        name="delete"
        v-bind="context"
      >
        <AccountDeletion :account="account" />
      </slot>
    </template>
    <slot
      v-if="failure"
      name="error"
      v-bind="context"
    >
      <p
        data-account="error"
        role="alert"
      >
        {{ failure }}
      </p>
    </slot>
    <!-- One status, always there: what an action said, or that the export is still being read. -->
    <p
      data-account="status"
      role="status"
      aria-live="polite"
    >
      {{ status || (account.isLoading.value ? t('loading') : '') }}
    </p>
    <slot
      name="footer"
      v-bind="context"
    />
    <ReauthenticateDialog />
  </div>
</template>

<style src="./AccountData.css"></style>
