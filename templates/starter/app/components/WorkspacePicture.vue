<script setup lang="ts">
// A drawing for the home page: the people of a workspace.
const people = [
  { name: 'Ada', role: 'Owner' },
  { name: 'Grace', role: 'Administrator' },
  { name: 'Linus', role: 'Invited' },
]
</script>

<template>
  <div
    class="picture"
    aria-hidden="true"
  >
    <p
      v-for="{ name, role } in people"
      :key="name"
      :class="{ waiting: role === 'Invited' }"
    >
      <span>{{ name[0] }}</span>
      <b>{{ name }}</b>
      {{ role }}
    </p>
  </div>
</template>

<style scoped>
.picture { display: grid; align-content: center; gap: 0.5rem; min-height: 17rem; padding: clamp(1.25rem, 4vw, 2.5rem); }
p { display: flex; align-items: center; gap: 0.75rem; margin: 0; padding: 0.6rem 1rem 0.6rem 0.6rem; border-radius: 999px; background: Canvas; box-shadow: 0 0 0 1px var(--bk-edge); }
span { display: grid; place-items: center; width: 2.25rem; height: 2.25rem; border-radius: 50%; background: var(--bk-accent); color: var(--bk-on-accent); font-weight: 700; }
b { flex: 1; }
.waiting { background: none; box-shadow: none; outline: 1px dashed var(--bk-accent); outline-offset: -1px; }
.waiting span { background: none; color: inherit; outline: 1px dashed var(--bk-accent); outline-offset: -1px; }
</style>
