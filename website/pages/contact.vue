<script setup lang="ts">
// Write to the people behind Panels. Signed in, the form asks for the message
// alone; without `auth: true` it asks visitors for a name and an address too.
// The page asks for a sign-in, the function behind it does not: a bot check
// guards that one (PROTECTION_PROOF_SECRET), and production refuses every
// message without it. Messages are in the admin console's Inbox tab. With no
// mailbox set (`email.contact.to`), nobody is emailed, so the form says so.
definePageMeta({ auth: true })
useSeoMeta({ title: 'Contact us' })
const labels = {
  sent: 'Thank you. Your message was received.',
  disclosure: 'The team reads messages in the admin console, and sends no answer by email.',
}
</script>

<template>
  <div class="page">
    <h1>Contact us</h1>
    <ContactForm :labels="labels" />
  </div>
</template>
