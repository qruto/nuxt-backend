<script setup lang="ts">
// A drawing for the home page: the code that signs a person in, typed once
// when the page opens. Its colours follow `--bk-accent`.
const code = ['4', '8', '2', '9', '1', '3']
</script>

<template>
  <div
    class="picture"
    aria-hidden="true"
  >
    <p>Your code</p>
    <p class="code">
      <span
        v-for="(digit, index) in code"
        :key="index"
        :style="{ '--turn': index }"
      ><b>{{ digit }}</b></span>
    </p>
    <p class="done">
      You're in.
    </p>
  </div>
</template>

<style scoped>
.picture { background: var(--bk-accent); color: var(--bk-on-accent); display: grid; align-content: center; gap: 1rem; min-height: clamp(16rem, 30vw, 25rem); padding: clamp(1.25rem, 3vw, 2.25rem); }
p { margin: 0; font-weight: 600; }
.code { display: grid; grid-template-columns: repeat(6, 1fr); gap: clamp(0.3rem, 0.8vw, 0.5rem); }
.code span { display: grid; place-items: center; aspect-ratio: 3 / 4; border-radius: 0.6rem; background: Canvas; color: CanvasText; }
.code b { font-size: clamp(1.5rem, 3vw, 2.25rem); font-variant-numeric: tabular-nums; }
.done { font-size: 1.5rem; letter-spacing: -0.02em; }

@media (prefers-reduced-motion: no-preference) {
  .code b { animation: land 160ms calc(500ms + var(--turn) * 130ms) ease-out backwards; }
  .done { animation: land 280ms 1500ms ease-out backwards; }
}
@keyframes land { from { opacity: 0; transform: translateY(0.35em); } }
</style>
