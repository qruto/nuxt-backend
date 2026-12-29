<!-- The right side of the header from lg up: what the reader sets, the
     package manager and the sounds of the keys, then the two that lead away,
     the release and GitHub. Each pair is closer to itself than to the other.
     Below lg the drawer (AppHeaderBody) has them.
     A menu's code is the heaviest part of the header, so it loads once the
     page is idle, and the drawer finds it loaded. -->
<template>
  <div class="hidden items-center gap-2 lg:flex xl:gap-4">
    <div class="flex items-center gap-1">
      <LazyPmMenu hydrate-on-idle />
      <SoundSwitch />
    </div>
    <div class="flex items-center">
      <LazyAppHeaderVersion hydrate-on-idle />
      <AppHeaderGithub />
    </div>
  </div>
</template>
