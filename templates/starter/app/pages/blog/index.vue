<script setup lang="ts">
// Every post in content/blog, the newest first.
const { data: posts } = await useAsyncData('blog', () => queryCollection('blog')
  .select('path', 'title', 'description', 'date')
  .order('date', 'DESC')
  .all())

// `nuxt build` writes the blog to files: this page tells it which posts there are.
prerenderRoutes(posts.value?.map(post => post.path) ?? [])

useSeoMeta({ title: 'Blog', description: 'What is new, and how to get more out of the app.' })
</script>

<template>
  <div class="blog wide">
    <h1>Blog</h1>
    <article
      v-for="post in posts"
      :key="post.path"
    >
      <time :datetime="post.date">{{ formatDay(post.date) }}</time>
      <div>
        <h2>
          <NuxtLink :to="post.path">
            {{ post.title }}
          </NuxtLink>
        </h2>
        <p>{{ post.description }}</p>
      </div>
    </article>
  </div>
</template>

<style scoped>
.blog { padding-block: clamp(1rem, 5vw, 4rem) clamp(4rem, 9vw, 7rem); }
h1 { margin-block-end: clamp(1.5rem, 5vw, 3rem); font-size: clamp(2.5rem, 6vw, 4rem); line-height: 1; letter-spacing: -0.045em; }
article { position: relative; display: grid; gap: 0.5rem 2rem; padding-block: 2rem; border-block-start: 1px solid var(--bk-edge); }
time { color: var(--bk-muted); line-height: 2.1rem; }
h2 { margin: 0 0 0.5rem; font-size: 1.75rem; line-height: 1.2; letter-spacing: -0.025em; text-wrap: balance; }
h2 a { color: inherit; text-decoration: none; }
/* The whole row opens the post. */
h2 a::after { content: ''; position: absolute; inset: 0; }
article:hover h2 a { color: var(--bk-accent); }
p { max-width: 60ch; margin: 0; }
@media (min-width: 48rem) { article { grid-template-columns: 3fr 9fr; } }
</style>
