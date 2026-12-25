<!-- The right side of the header from lg up: the package manager, the release
     and the way out to GitHub. Below lg the drawer (AppHeaderBody) has them. -->
<template>
  <div class="hidden items-center gap-3 lg:flex">
    <PmMenu />
    <AppHeaderVersion />
    <AppHeaderGithub />
  </div>
</template>
