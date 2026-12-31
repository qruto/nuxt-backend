<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { busyAttributes } from '../../../core/a11y'
import { formatDate } from '../../../core/utils/format'
import type { WorkspaceInviteLinkProps } from '../../../parts'
import { injectWorkspaceSettingsContext } from './workspace-settings'

/** `<WorkspaceSettings>`'s invite link, for the workspace's owners and admins: make one, copy it, see how many joined and until when it works, replace it, close it. Nothing in an app without invite links. */
defineOptions({ name: 'WorkspaceInviteLink' })
const props = defineProps<WorkspaceInviteLinkProps>()
const view = injectWorkspaceSettingsContext('WorkspaceInviteLink')
const { t, locale } = view.labels

const pending = (key: string) => view.context.value.pending === key
const link = computed(() => props.inviteLink.link.value)
/** The link that was made last, working or not; `null` before one. */
const made = computed(() => (link.value && 'token' in link.value ? link.value : null))
const url = computed(() => props.inviteLink.url.value)

// A browser may refuse the clipboard: the link is on screen to copy by hand.
const copied = ref<boolean | null>(null)
watch(url, () => {
  copied.value = null
})
async function copy() {
  if (!url.value) return
  copied.value = await navigator.clipboard.writeText(url.value).then(() => true, () => false)
}
</script>

<template>
  <section
    v-if="link && link.state !== 'off'"
    data-settings="section-invite-link"
    :data-state="link.state"
  >
    <h3 data-settings="section-title">
      {{ t('inviteLink.title') }}
    </h3>
    <p data-settings="invite-link-intro">
      {{ t('inviteLink.intro') }}
    </p>
    <template v-if="made">
      <label
        v-if="url"
        data-settings="label-invite-link"
      >
        {{ t('inviteLink.label') }}
        <input
          data-settings="invite-link"
          type="text"
          readonly
          :value="url"
          :aria-describedby="view.partId('link', 'state')"
        >
      </label>
      <p
        :id="view.partId('link', 'state')"
        data-settings="invite-link-state"
      >
        <template v-if="made.state === 'expired'">
          {{ t('inviteLink.expired') }}
        </template>
        <template v-else-if="made.state === 'used-up'">
          {{ t('inviteLink.usedUp') }}
        </template>
        <template v-else>
          {{ t('inviteLink.state', { uses: made.uses, places: made.maxUses, date: formatDate(made.expiresAt, { dateStyle: 'medium' }, locale) }) }}
        </template>
      </p>
    </template>
    <div data-settings="invite-link-actions">
      <button
        v-if="url"
        data-settings="copy-link"
        type="button"
        @click="copy"
      >
        {{ copied ? t('inviteLink.copied') : t('inviteLink.copy') }}
      </button>
      <button
        data-settings="create-link"
        type="button"
        v-bind="busyAttributes(pending('link:create'))"
        @click="view.context.value.createInviteLink()"
      >
        {{ pending('link:create') ? t('inviteLink.creating') : made ? t('inviteLink.replace') : t('inviteLink.create') }}
      </button>
      <button
        v-if="url"
        data-settings="revoke-link"
        type="button"
        v-bind="busyAttributes(pending('link:revoke'))"
        @click="view.context.value.revokeInviteLink()"
      >
        {{ pending('link:revoke') ? t('inviteLink.revoking') : t('inviteLink.revoke') }}
      </button>
    </div>
    <p
      v-if="copied !== null"
      data-settings="copy-outcome"
      :role="copied ? 'status' : 'alert'"
    >
      {{ copied ? t('inviteLink.copiedHint') : t('inviteLink.copyFailed') }}
    </p>
  </section>
</template>

<style src="./WorkspaceInviteLink.css"></style>
