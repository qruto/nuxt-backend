import { defineCollection, defineContentConfig } from '@nuxt/content'
import { defineSitemapSchema } from '@nuxtjs/sitemap/content'
import { z } from 'zod'

// The blog: one Markdown file per post in content/blog, read by app/pages/blog.
export default defineContentConfig({
  collections: {
    blog: defineCollection({
      type: 'page',
      source: 'blog/*.md',
      schema: z.object({
        // The day it is published, as 2026-12-31. The newest post comes first.
        date: z.iso.date(),
        sitemap: defineSitemapSchema(),
      }),
    }),
  },
})
