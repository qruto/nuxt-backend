<template>
  <!-- A drawing for the home page: the bell, with something new under it. -->
  <div
    class="picture"
    aria-hidden="true"
  >
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="1.25"
      stroke-linecap="round"
      stroke-linejoin="round"
    >
      <path d="M6 9a6 6 0 0 1 12 0c0 6 2.5 7.5 2.5 7.5h-17S6 15 6 9" />
      <path d="M10.2 20a2 2 0 0 0 3.6 0" />
    </svg>
    <span>1</span>
    <p>Linus joined your workspace</p>
  </div>
</template>

<style scoped>
.picture { position: relative; display: grid; place-items: center; align-content: center; gap: 1.25rem; min-height: 17rem; padding: clamp(1.25rem, 4vw, 2.5rem); }
svg { width: 7rem; }
span { position: absolute; display: grid; place-items: center; width: 2rem; height: 2rem; border-radius: 50%; background: var(--bk-accent); color: var(--bk-on-accent); font-weight: 700; translate: 2rem -4.25rem; }
p { margin: 0; padding: 0.6rem 1rem; border-radius: 0.75rem; background: Canvas; box-shadow: 0 0 0 1px var(--bk-edge); font-weight: 600; text-align: center; }
</style>
