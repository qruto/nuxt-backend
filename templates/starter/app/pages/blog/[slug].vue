<script setup lang="ts">
const route = useRoute('blog-slug')
const { data: post } = await useAsyncData(route.path, () => queryCollection('blog').path(route.path).first())
if (!post.value) throw createError({ statusCode: 404, statusMessage: 'No post here', fatal: true })

useSeoMeta({
  title: () => post.value?.title,
  description: () => post.value?.description,
  ogTitle: () => post.value?.title,
  ogDescription: () => post.value?.description,
  ogType: 'article',
  articlePublishedTime: () => post.value?.date,
})
</script>

<template>
  <article
    v-if="post"
    class="post"
  >
    <header>
      <time :datetime="post.date">{{ formatDay(post.date) }}</time>
      <h1>{{ post.title }}</h1>
      <p class="lead">
        {{ post.description }}
      </p>
    </header>
    <ContentRenderer
      :value="post"
      class="prose"
    />
    <footer>
      <NuxtLink to="/blog">
        All posts
      </NuxtLink>
    </footer>
  </article>
</template>

<style scoped>
.post { max-width: 42rem; margin: 0 auto; padding-block: clamp(1rem, 5vw, 4rem) clamp(4rem, 9vw, 7rem); }
time { color: var(--bk-muted); }
h1 { margin-block: 0.75rem 1.25rem; font-size: clamp(2.25rem, 6vw, 3.5rem); line-height: 1.05; letter-spacing: -0.04em; text-wrap: balance; }
.prose { margin-block: 3rem; }
footer { padding-block-start: 1.5rem; border-block-start: 1px solid var(--bk-edge); }
footer a { color: var(--bk-accent); }
</style>
