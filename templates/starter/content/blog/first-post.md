---
title: Write your first post
description: A post is one text file. Here is where it goes, what it starts with, and how to put a picture in it.
date: 2026-12-31
---

This post is an example. Change it into your own, or delete its file: `content/blog/first-post.md`.

## Where a post lives

Every file in `content/blog` is a post, and the file's name is its address. `first-post.md` opens at `/blog/first-post`. Once people have the link, keep the name.

A post starts with three lines between dashes:

```md
---
title: Write your first post
description: One or two sentences on what a reader gets.
date: 2026-12-31
---
```

The title and the description are what search results show. The date puts the newest post first.

## How to write it

The text is Markdown. These are the parts you need most:

- `## A heading` starts a new part.
- `**bold**` makes a word **stand out**.
- `[a link](/pricing)` takes people somewhere.
- `![A red bicycle by a wall](/blog/bicycle.jpg)` shows the picture `public/blog/bicycle.jpg`. The words in the brackets say what is in it, for people who can't see it.

While the app runs on your machine, the page changes each time you save.

## How it goes online

Commit the file and deploy. The build turns every post into a page of its own and adds it to `/sitemap.xml`, the list that search engines read.
