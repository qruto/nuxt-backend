<template>
  <!-- The doctor (Doctor.vue), whose script loads as the reader comes near it, as an instrument's does. -->
  <LazyHomeDoctor :hydrate-on-visible="{ rootMargin: '300px' }" />
</template>
