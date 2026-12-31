---
title: "Reference"
description: "Every name the package gives you, by where you meet it: configuration, the Nuxt app, components, the backend, the CLI and the generated API. Start here to find the page that lists what you need."
kind: landing
navigation:
  title: Overview
  icon: i-pixelarticons-compass
---

The reference lists every name the package gives you, exactly, so you can look one up while you build. It follows the shape of the package: its configuration, what it adds to the Nuxt app, its components, the backend it mounts, and its CLI. The [API reference](/docs/reference/api) comes last. TypeDoc generates it from the types, with a page per import path and one for the composables.

The pages describe the code as it is. Their tables are generated from it, and a test fails when the two drift apart. The [Roadmap](/docs/start/roadmap) says what waits for a later release.

Two links at the top of a page lead to the code: **Source** opens the code the page describes, and **API** the generated page of what it documents. A name marked experimental may change shape in a minor release ([Stability](/docs/operate/releases/stability)).

## What you get

The number of composables, components, functions and other things the package ships:

::what-you-get{area="reference"}
::

## Package

Three pages list what the package has, each for a different question:

| Your question | Page |
|---|---|
| Does the package do this, and is it ready? | [Feature map](/docs/reference/feature-map) |
| What does this part need, and which service powers it? | [Capabilities](/docs/reference/capabilities) |
| What is the exact name to write in my code or terminal? | [Cheat sheet](/docs/reference/cheat-sheet) |

::card-group
  :::card{icon="i-pixelarticons-map" title="Feature map" to="/docs/reference/feature-map"}
  Every feature, with its status and a link to its page.
  :::

  :::card{icon="i-pixelarticons-dashboard" title="Capabilities" to="/docs/reference/capabilities"}
  The twelve parts of the package: the service behind each, its variables, its findings, its docs, and where to see it in the playground.
  :::

  :::card{icon="i-pixelarticons-book" title="Glossary" to="/docs/reference/glossary"}
  What each of the package's words means, with the name a provider uses for the same thing.
  :::

  :::card{icon="i-pixelarticons-script-text" title="Cheat sheet" to="/docs/reference/cheat-sheet"}
  The exact name of every composable, component, backend helper, command, variable, error code and option.
  :::

  :::card{icon="i-pixelarticons-package" title="Package entrypoints" to="/docs/reference/entrypoints"}
  The exports map and the import tree: what each subpath exports and where it runs.
  :::

  :::card{icon="i-pixelarticons-globe" title="Ecosystem" to="/docs/reference/ecosystem"}
  Which Nuxt modules, Convex components and agent tools the package ships, supports or leaves out.
  :::
::

## Configuration

::card-group
  :::card{icon="i-pixelarticons-settings-cog" title="Module options" to="/docs/reference/configuration/module-options"}
  [Where each setting lives](/docs/reference/configuration/module-options#where-each-setting-lives), every `backend` option with its default, the removed ones, and the runtime config.
  :::

  :::card{icon="i-pixelarticons-key" title="Environment variables" to="/docs/reference/configuration/environment-variables"}
  Every variable by group, with where it is read and what needs it.
  :::

  :::card{icon="i-pixelarticons-colors-swatch" title="App config" to="/docs/reference/configuration/app-config"}
  Every `appConfig.backend` key with its type and default.
  :::

  :::card{icon="i-pixelarticons-text-start-t" title="Labels" to="/docs/reference/configuration/labels"}
  Every label group and key, with its English default and its params.
  :::

  :::card{icon="i-pixelarticons-folder" title="Project files" to="/docs/reference/configuration/project-files"}
  Every file `init` writes, what goes in `backend.ts`, and the files you add.
  :::

  :::card{icon="i-pixelarticons-notebook" title="Catalog files" to="/docs/reference/configuration/catalogs"}
  The fields of the billing catalog and the id map `billing sync` writes.
  :::
::

## Nuxt app

::card-group
  :::card{icon="i-pixelarticons-code" title="Composables" to="/docs/reference/nuxt/composables"}
  Every composable the module registers, by area, with its signature.
  :::

  :::card{icon="i-pixelarticons-checklist" title="Composable conventions" to="/docs/reference/nuxt/conventions"}
  The shape every composable returns: loading, pending and errors.
  :::

  :::card{icon="i-pixelarticons-terminal" title="Server, client and aliases" to="/docs/reference/nuxt"}
  The [server helpers](/docs/reference/nuxt#server-utilities), the [client](/docs/reference/nuxt#backend-client) behind `useBackendClient()`, and the [`#backend` aliases](/docs/reference/nuxt#import-aliases).
  :::

::

## Components

::card-group
  :::card{icon="i-pixelarticons-shapes" title="Components" to="/docs/reference/components"}
  Every component by area with its status, and the contract each keeps.
  :::

  :::card{icon="i-pixelarticons-user" title="Account components" to="/docs/reference/components/account"}
  The sign-in form, the waitlist form, the consent prompt, the profile and security settings, and the account's data.
  :::

  :::card{icon="i-pixelarticons-building" title="Workspace and admin components" to="/docs/reference/components/workspaces"}
  The workspace settings, the invitation page, the activity trail and the admin console.
  :::

  :::card{icon="i-pixelarticons-credit-card" title="Billing components" to="/docs/reference/components/billing"}
  The pricing table, checkout and portal links, billing and usage history, and the upgrade prompt.
  :::

  :::card{icon="i-pixelarticons-shield" title="Shell, gates and notices" to="/docs/reference/components/shell"}
  The gate, the notice region, the app shell, the notification inbox, the upload and contact forms, the 403 and the connection status.
  :::

  :::card{icon="i-pixelarticons-university" title="Legal page components" to="/docs/reference/components/legal"}
  The parts that fill your own privacy notice, terms and subprocessors page.
  :::

  :::card{icon="i-pixelarticons-colors-swatch" title="Theme tokens" to="/docs/reference/components/theme-tokens"}
  Every `--bk-*` token and `data-*` family.
  :::
::

## Backend

::card-group
  :::card{icon="i-pixelarticons-cloud-server" title="Functions and access" to="/docs/reference/backend"}
  The packaged functions, the options of `defineBackend`, and who may call what.
  :::

  :::card{icon="i-pixelarticons-box" title="Component API" to="/docs/reference/backend/component"}
  The functions and tables of the `backend` component.
  :::

  :::card{icon="i-pixelarticons-directions" title="HTTP routes" to="/docs/reference/backend/http-routes"}
  Every route the package mounts, on the deployment and in the app.
  :::

  :::card{icon="i-pixelarticons-radio-tower" title="Events" to="/docs/reference/backend/events"}
  The backend's own events, the provider events, and what the package does with each.
  :::

  :::card{icon="i-pixelarticons-warning-diamond" title="Errors" to="/docs/reference/backend/errors"}
  Every code the package refuses with, its fields, label and status.
  :::

  :::card{icon="i-pixelarticons-anchor" title="Hooks and guarantees" to="/docs/reference/backend/hooks"}
  Every hook the package calls, and what it promises about each call.
  :::

  :::card{icon="i-pixelarticons-speed-fast" title="Limits and retention" to="/docs/reference/backend/limits"}
  Every rate limit, window and lifetime, read from the code that enforces it.
  :::

  :::card{icon="i-pixelarticons-script-text" title="Log codes" to="/docs/reference/backend/log-codes"}
  Every line the package writes to the log: what happened, and what to do.
  :::
::

## CLI

::card-group
  :::card{icon="i-pixelarticons-terminal" title="CLI" to="/docs/reference/cli"}
  Every command with its flags, side effects, JSON and exit codes.
  :::

  :::card{icon="i-pixelarticons-thermometer" title="Diagnostics" to="/docs/reference/cli/diagnostics"}
  Every `doctor` finding: what it checks, when it fails, and its fix.
  :::
::

## API (generated)

::card-group
  :::card{icon="i-pixelarticons-braces" title="API reference" to="/docs/reference/api"}
  The TypeScript reference for every public import path and auto-imported composable.
  :::
::
