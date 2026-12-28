<script setup lang="ts">
// Moderation misses things: a signed-in reader's quick report reaches the admin
// console's Reports tab. Signed out, the public notice form takes it, with the
// strip and its own address in the link. On a shared page that is not the
// page's address: a share link's token opens the strip for anyone who sees it.
const props = defineProps<{ stripId: string }>()
const router = useRouter()
const { origin } = useRequestURL()
const report = useReportForm(() => ({ table: 'strips', id: props.stripId }), {
  mode: 'quick',
  url: () => origin + router.resolve({ name: 'strips-id', params: { id: props.stripId } }).href,
  reasons: ['abuse', 'sexual', 'violence', 'spam', 'other'],
})
const { t } = report.labels
</script>

<template>
  <template v-if="!report.isLoading.value">
    <NuxtLink
      v-if="!report.isSignedIn.value && report.noticePath.value"
      :to="report.noticePath.value"
    >
      Report this strip
    </NuxtLink>
    <details v-else>
      <summary>Report this strip</summary>
      <form v-bind="report.bind.root">
        <fieldset v-bind="report.bind.reasons">
          <legend>{{ t('content.reason') }}</legend>
          <label
            v-for="reason in report.reasons.value"
            :key="reason"
          >
            <input v-bind="report.bind.reason(reason)">
            {{ t(`reasons.${reason}`) }}
          </label>
        </fieldset>
        <div v-bind="report.bind.honeypot">
          <input v-bind="report.bind.honeypotInput">
        </div>
        <p
          v-if="report.error.value"
          v-bind="report.bind.errorText"
        >
          {{ report.labels.errorMessage(report.error.value) }}
        </p>
        <button v-bind="report.bind.submit">
          {{ t('send') }}
        </button>
        <p v-bind="report.bind.status">
          {{ report.announcement.value }}
        </p>
      </form>
    </details>
  </template>
</template>
