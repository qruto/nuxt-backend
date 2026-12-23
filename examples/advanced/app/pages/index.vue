<script setup lang="ts">
const { isSignedIn } = useAuth()
</script>

<template>
  <main>
    <h1>Advanced example</h1>
    <p class="muted">
      Every <code>nuxt-backend</code> customization point exercised: a locally
      installed (and schema-extended) backend component, a customized app
      definition (extra env var, an unmounted component), custom email templates,
      custom webhook paths and hooks, explicit billing config, and a custom
      invitation accept page. See the README for the map.
    </p>
    <div class="row">
      <NuxtLink
        v-if="isSignedIn"
        to="/app"
        class="button primary"
      >
        Open the app
      </NuxtLink>
      <NuxtLink
        v-else
        to="/login"
        class="button primary"
      >
        Sign in
      </NuxtLink>
    </div>
  </main>
</template>
