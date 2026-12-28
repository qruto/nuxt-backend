<!-- The right side of the header from lg up: the package manager, the release
     and the way out to GitHub. Below lg the drawer (AppHeaderBody) has them.
     A menu's code is the heaviest part of the header, so it loads once the
     page is idle, and the drawer finds it loaded. -->
<template>
  <div class="hidden items-center gap-3 lg:flex">
    <LazyPmMenu hydrate-on-idle />
    <LazyAppHeaderVersion hydrate-on-idle />
    <AppHeaderGithub />
  </div>
</template>
