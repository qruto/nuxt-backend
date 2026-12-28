<script setup lang="ts">
definePageMeta({ auth: true })
useSeoMeta({ title: 'Notifications' })
</script>

<template>
  <div class="page">
    <h1>Notifications</h1>
    <NotifyChannels />
  </div>
</template>
