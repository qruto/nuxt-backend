<script setup lang="ts">
// Write to the people behind Panels. Signed in, the form asks for the message
// alone; without `auth: true` it is open to visitors too, and asks them for
// a name and an address. The public demo keeps no real address, so Panels
// asks for a sign-in. Messages are in the admin console's Inbox tab.
definePageMeta({ auth: true })
</script>

<template>
  <div class="page">
    <h1>Contact us</h1>
    <ContactForm />
  </div>
</template>
