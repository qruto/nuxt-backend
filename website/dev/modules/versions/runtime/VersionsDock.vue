<script setup lang="ts">
import { type Ref, ref } from 'vue'
import { CHOICES, type Picks } from './registry'

/** The dock: every choice with its versions, and Save. */
const props = defineProps<{ picks: Ref<Picks>, save: () => Promise<unknown> }>()
const emit = defineEmits<{ pick: [next: Picks] }>()

const picks = props.picks
const open = ref(window.innerWidth >= 1024)
const said = ref('')

async function keep() {
  said.value = await props.save().then(() => 'Saved', () => 'Not saved')
}
function pick(id: string, version: string) {
  said.value = ''
  emit('pick', { [id]: version })
}
</script>

<template>
  <aside
    class="versions-dock"
    aria-label="Design versions"
  >
    <template v-if="open">
      <div
        v-for="choice in CHOICES"
        :key="choice.id"
        role="group"
        :aria-label="choice.label"
      >
        <span>{{ choice.label }}</span>
        <button
          v-for="version in choice.versions"
          :key="version"
          type="button"
          :aria-pressed="picks[choice.id] === version"
          @click="pick(choice.id, version)"
        >
          {{ version }}
        </button>
      </div>
    </template>
    <footer>
      <span role="status">{{ said }}</span>
      <button
        type="button"
        :aria-expanded="open"
        @click="open = !open"
      >
        {{ open ? 'Hide' : 'Versions' }}
      </button>
      <button
        v-if="open"
        type="button"
        class="versions-save"
        @click="keep"
      >
        Save
      </button>
    </footer>
  </aside>
</template>
