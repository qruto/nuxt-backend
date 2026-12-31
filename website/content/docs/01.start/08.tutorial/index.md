---
title: Build a creative app
description: "Build Panels, an app that draws comic strips, from an empty folder to the web: sign-in, credits, photo uploads, AI drawing, notifications, share links, tests and a deploy."
kind: landing
capability: tools
navigation:
  title: Tutorial
  icon: i-pixelarticons-teach
---

In six parts you build Panels, an app people pay to use. They sign in, buy credits, add a photo, and turn an idea into a comic strip that an AI model draws. The app tells them when the strip is ready, and they share it with a link.

You need Node 24.11 or later, and to know a little Nuxt. You don't need to know Convex, the database and server functions that the backend runs on: each part explains what it uses. For a first look in under 15 minutes, do the [Quickstart](/docs/start/quickstart) instead.

## The parts

| Part | You add | Accounts | Time |
|---|---|---|---|
| [1. Sign in](/docs/start/tutorial/sign-in) | Sign-in, and strips that belong to a workspace | None | 15 min |
| [2. Sell credits](/docs/start/tutorial/credits) | A price list and a checkout | [Polar](/docs/build/billing/providers/polar) sandbox | 15 min |
| [3. Accept photos](/docs/start/tutorial/uploads) | Uploads, a safety check and a report button | [AI gateway](/docs/build/ai/models/gateway) | 20 min |
| [4. Generate strips](/docs/start/tutorial/generate) | The drawing, in a queue, paid with credits | The same gateway | 25 min |
| [5. Notify and share](/docs/start/tutorial/notify-and-share) | "Your strip is ready", and share links | [Resend](/docs/build/email/resend) | 20 min |
| [6. Test and deploy](/docs/start/tutorial/deploy) | Tests, and the app on the web | [Convex](/docs/build/data/convex) and [Vercel](/docs/ship/deploy/vercel) | 30 min |

Each part ends with an app that works, so you can stop after any of them. The sandboxes are free. The only thing you pay for is the drawing in parts 3 and 4: a few cents for each strip.

## How it fits together

You write one `backend` folder and a few pages. The package brings the rest: the sign-in page, the pricing page, the settings, and the functions behind them.

| File | What you put in it |
|---|---|
| `backend/backend.ts` | One `defineBackend` call. Each part adds a key to it: `billing`, `storage`, `ai`, `email` |
| `backend/schema.ts` | Your tables |
| `backend/strips.ts` | Your functions: start a strip, add a photo, draw it, share it |
| `backend/jobs.ts` | The queue that draws |
| `app/pages/strips/` | The list of strips, and the page of one strip |

## See it finished

The [demo](/docs/start/templates#try-the-demo) on this site is the same app, and so is the [Panels template](/docs/start/templates#panels). The tutorial's code is the template's code.

The finished app also has features that the tutorial leaves out. Each is a key or a component, with a guide of its own:

- A [search](/docs/build/data/read-write) over your strips.
- A [checklist](/docs/build/growth/engage) of first steps.
- A [contact form](/docs/build/email/inbound).
- A [launch offer](/docs/build/growth/offers).
- An [offer to stay](/docs/build/growth/engage/cancel-flow) for someone who cancels.
- [Invited friends](/docs/build/growth/offers/referrals).

::card-group
  :::card{icon="i-pixelarticons-login" title="Start with part 1" to="/docs/start/tutorial/sign-in"}
  Create the app and sign in. No account needed.
  :::

  :::card{icon="i-pixelarticons-play" title="Try the demo" to="/docs/start/templates#try-the-demo"}
  Use the finished app in your browser.
  :::
::
