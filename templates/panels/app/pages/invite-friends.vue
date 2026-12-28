<script setup lang="ts">
// A person's referral link, and the friends it brought. What each side gets
// is the `referrals` key of backend/backend.ts; a link opens the packaged
// page at /r/<code>. The card's own opening line promises both sides a reward,
// which a provider without discounts gives the inviter alone.
definePageMeta({ auth: true })
useSeoMeta({ title: 'Invite friends' })
const labels = { title: 'How it works', intro: 'Share your link with a friend who has no account here yet.' }
</script>

<template>
  <div class="page">
    <h1>Invite friends</h1>
    <ReferralCard :labels="labels" />
  </div>
</template>
