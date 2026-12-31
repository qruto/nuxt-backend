---
title: "Data, files and jobs"
description: "Build your own part of the backend: tables and functions, pages that update by themselves, files that people upload, an API for other programs, and work that runs in the background."
kind: landing
navigation:
  title: Overview
  icon: i-pixelarticons-database
---

Here you build your app's own features. You describe a table, write a function that reads it, and show the result on a page. When the data changes, every open page changes with it.

```ts [backend/strips.ts]
export const list = member.query({
  args: {},
  returns: v.array(strip),
  handler: async ctx => ctx.db.query('strips')
    .withIndex('by_workspace', q => q.eq('workspaceId', ctx.workspace.id))
    .take(50),
})
```

`member` lets in only members of the active [workspace](/docs/build/auth/workspaces). On the page, `useQuery` reads the list and keeps it up to date. It waits, with `'skip'`, until the person is signed in:

```ts
const strips = useQuery(api.strips.list, () => (isAuthenticated.value ? {} : 'skip'))
```

There is no API route to write, no cache to refresh and no polling. [Your data](/docs/build/data/your-data) has the whole example, ready to copy.

Your database and your functions run on [Convex](/docs/build/data/convex). You don't have to know it: these pages explain what you need. You can also use all of it directly, as [its documentation](https://docs.convex.dev) describes.

## Start here

Read the first two in order, and the others when you need them:

::card-group
  :::card{icon="i-pixelarticons-table" title="Your data" to="/docs/build/data/your-data"}
  Add a table, and functions that only let the right people in.
  :::

  :::card{icon="i-pixelarticons-zap" title="Query and update data" to="/docs/build/data/read-write"}
  Live reads, writes, long lists, search, and a dropped connection.
  :::

  :::card{icon="i-pixelarticons-server" title="Render data on the server" to="/docs/build/data/read-write/server-rendering"}
  Pages that arrive with their data, and then go live.
  :::

  :::card{icon="i-pixelarticons-warning-diamond" title="Handle errors" to="/docs/build/data/read-write/errors"}
  Why a call was refused, and what to offer instead.
  :::

  :::card{icon="i-pixelarticons-calculator" title="Keep counts and sums" to="/docs/build/data/read-write/aggregates"}
  Numbers that stay fast however much data you have.
  :::

  :::card{icon="i-pixelarticons-users" title="Show who is here" to="/docs/build/data/read-write/presence"}
  The other people who have the same page open.
  :::
::

## Files

Photos and other files that people upload, kept beside your rows:

::card-group
  :::card{icon="i-pixelarticons-files" title="Files" to="/docs/build/data/files"}
  Keep a photo with its row, delete it with its row, and [show it](/docs/build/data/files#show-images) at the right size.
  :::

  :::card{icon="i-pixelarticons-image" title="Accept checked uploads" to="/docs/build/data/files/checked-uploads"}
  Sizes, types and quotas, large files, and a ready-made field.
  :::

  :::card{icon="i-pixelarticons-link" title="Share by link" to="/docs/build/data/files/share-links"}
  A public page for one row, that its owner turns on and off.
  :::
::

## For other programs

A way in for a customer's own scripts and tools:

::card-group
  :::card{icon="i-pixelarticons-lock" title="Let other programs in" to="/docs/build/data/api"}
  API keys for a workspace, and a page to manage them.
  :::

  :::card{icon="i-pixelarticons-code" title="Write an endpoint" to="/docs/build/data/api/endpoints"}
  What a program can read and change, one address at a time.
  :::

  :::card{icon="i-pixelarticons-book-open" title="Describe your API" to="/docs/build/data/api/description"}
  A file that documentation and client libraries are made from.
  :::
::

## In the background

Work that nobody has to wait for:

::card-group
  :::card{icon="i-pixelarticons-clock" title="Background work" to="/docs/build/data/jobs"}
  Run something later, on a schedule, or a few at a time.
  :::

  :::card{icon="i-pixelarticons-git-merge" title="Run a durable workflow" to="/docs/build/data/jobs/workflows"}
  Several steps that must all happen, over minutes or days.
  :::

  :::card{icon="i-pixelarticons-sync" title="Migrate data" to="/docs/build/data/jobs/migrations"}
  Change rows that already exist while the app keeps running.
  :::

  :::card{icon="i-pixelarticons-send" title="Send webhooks" to="/docs/build/data/jobs/webhooks"}
  Tell a customer's own systems what happened in your app.
  :::

  :::card{icon="i-pixelarticons-hourglass" title="Delete old data on a schedule" to="/docs/build/data/retention"}
  Keep rows only as long as you need them.
  :::
::

## What you get

This list is made from the code. Each name links to its reference.

::what-you-get{area="data"}
::

## Not included

- **Another database.** Convex stores your data, and that is what makes every page live. There is no adapter for SQL.
- **Video processing.** You can store a video and play it in a page as it is. To convert it, or to change its quality with the viewer's connection, use a video service.
