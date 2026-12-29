<script setup lang="ts">
import OnboardingFlow from '../../../src/runtime/auth/components/account/OnboardingFlow.vue'
</script>

<template>
  <OnboardingFlow :steps="['profile', 'workspace']">
    <template #profile="{ step, next }">
      <button
        class="first"
        @click="next()"
      >
        My {{ step }}
      </button>
    </template>
    <template #workspace="{ step, back }">
      <button
        class="second"
        @click="back()"
      >
        My {{ step }}
      </button>
    </template>
  </OnboardingFlow>
</template>
