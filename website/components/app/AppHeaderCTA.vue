<!-- The right side of the header from lg up: the package manager, a field,
     then the two that lead away, the release and GitHub, closer to each other
     than to it. Below lg the drawer (AppHeaderBody) has them.
     A menu's code is the heaviest part of the header, so it loads once the
     page is idle, and the drawer finds it loaded. -->
<template>
  <div class="hidden items-center gap-4 lg:flex">
    <LazyPmMenu hydrate-on-idle />
    <div class="flex items-center">
      <LazyAppHeaderVersion hydrate-on-idle />
      <AppHeaderGithub />
    </div>
  </div>
</template>
