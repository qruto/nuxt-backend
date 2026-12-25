<script setup lang="ts">
// A person's referral link, and the friends it brought. What each side gets
// is the `referrals` key of backend/backend.ts; a link opens the packaged
// page at /r/<code>.
definePageMeta({ auth: true })
</script>

<template>
  <div class="page">
    <h1>Invite friends</h1>
    <ReferralCard :labels="{ title: 'How it works' }" />
  </div>
</template>
