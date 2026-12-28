<script setup lang="ts">
// Slots as an app writes them: compiled from a template, so Vue updates only
// what the compiler marked as changing. `h()` in a test marks nothing.
import Gate from '../../../src/runtime/shell/components/Gate.vue'

const { word = 'now' } = defineProps<{ word?: string }>()
const emit = defineEmits<{ export: [], upgrade: [] }>()
</script>

<template>
  <div>
    <Gate feature="premium">
      <button
        class="primary"
        @click="emit('export')"
      >
        Export {{ word }}
      </button>
      <template #loading>
        <button
          class="skeleton"
          disabled
        >
          Loading {{ word }}
        </button>
      </template>
      <template #fallback>
        <button
          class="ghost"
          @click="emit('upgrade')"
        >
          Upgrade {{ word }}
        </button>
      </template>
    </Gate>
    <!-- eslint-disable-next-line vue/singleline-html-element-content-newline -- the space between them is what is tested -->
    <Gate signed-in><a href="/one">One</a> <a href="/two">Two</a></Gate>
  </div>
</template>
