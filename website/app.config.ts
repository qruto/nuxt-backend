// A border and a radius, every side and corner of them, as tailwind-merge
// groups them: a part that replaces a component's border or radius has to
// replace all of it, or a `border-b` or `rounded-t-md` the component also
// names outlives the part (a currentColor line under the header, a 12px
// corner on a 16px code plate). test/docs/design-merge.test.ts holds these
// lists to the groups tailwind-merge declares.
const SIDES = ['x', 'y', 's', 'e', 'bs', 'be', 't', 'r', 'b', 'l']
const CORNERS = ['s', 'e', 't', 'r', 'b', 'l', 'ss', 'se', 'ee', 'es', 'tl', 'tr', 'br', 'bl']
const BORDER = ['border-w', 'border-color', ...SIDES.flatMap(side => [`border-w-${side}`, `border-color-${side}`])]
const RADIUS = ['rounded', ...CORNERS.map(corner => `rounded-${corner}`)]

export default defineAppConfig({
  // The backend block of templates/panels/app/app.config.ts, as it is: the
  // site serves Panels under /playground (scripts/sync-panels.mjs), and
  // test/unit/panels-sync.test.ts keeps the two equal.
  backend: {
    // <BackendNotices> in the shell offers more credits below this balance.
    billing: { lowCreditsThreshold: 30 },
    // A notification's words are labels: the inbox reads them here, its email and its
    // push from labels.generated.ts, which the module writes from this file. App
    // config is one language's copy, and Panels speaks one. A multi-language app
    // gives its words per language in its i18n messages instead:
    // https://nuxt-backend.dev/docs/build/ui/customize/labels#one-language-or-many
    labels: {
      notifications: {
        strip_ready: { title: 'Your strip is ready', body: 'Open it to read and share it.' },
      },
      // Panels' own events (backend/strips.ts) as the activity trail words them.
      audit: {
        events: {
          app: {
            strip_started: '{actor} started a strip',
            strip_ready: 'A strip started by {subject} is ready',
          },
        },
      },
      // Panels' own refusals (backend/strips.ts), each a code and a reason,
      // read as errors.<code>_<reason>.
      errors: {
        forbidden_passkey_required: 'On the public demo, an idea of your own needs a passkey sign-in. Add a passkey on your security page, sign in with it, or start from one of the ideas above.',
        forbidden_hidden: 'An administrator hid this strip after a report. It can no longer be drawn or changed.',
        forbidden_not_yours: 'Only the person who started this strip, or an owner or administrator of the workspace, can delete it.',
        forbidden_reported: 'Someone reported this strip. It can be deleted once an administrator has looked at the report.',
        not_ready_idea_not_drawn: 'The demo has not drawn this idea yet. Start from another one.',
        invalid_input_not_stopped: 'This strip is still drawing, or done. Nothing to try again.',
        invalid_input_still_drawing: 'This strip is still being drawn. Cancel the drawing on its page first, or wait until it is done.',
      },
    },
  },

  // Full-text search over SQLite FTS5 rather than Fuse, so a query ranks
  // sections by relevance; components/app/AppSearch.vue ranks the generated
  // reference below the pages written by hand.
  search: { fts: true },

  docus: {
    locale: 'en',
    // System preference with a toggle (EDC works in both light and dark).
    colorMode: '',
  },

  ui: {
    colors: {
      // No brand colour. The site speaks in three status signals — green (go /
      // ok / live / primary action), yellow (attention / idle / secondary /
      // experimental), red (danger / error / destructive) — on gunmetal.
      // app.css re-tones Tailwind's `green`, `amber` (which carries the
      // yellow), `red` and `zinc` ramps in `@theme static`, so every Nuxt UI
      // alias below lands on the house palette natively (Nuxt UI binds each
      // alias to the ramp's 500 step in light, 400 in dark — both text-safe
      // here). Key set = Nuxt UI 4's default `theme.colors` aliases + `neutral`.
      primary: 'green',
      secondary: 'amber',
      success: 'green',
      // No blue: `info` (the ::note callout colour, normally blue) is amber —
      // a note is attention, not a status.
      info: 'amber',
      warning: 'amber',
      error: 'red',
      neutral: 'zinc',
    },
    // The parts (assets/css/depth.css, console.css) are Tailwind utilities,
    // so in a Nuxt UI slot string they meet the component's own classes. A
    // part's class group conflicts with what the part draws, so the part,
    // named last, replaces the component's background, ring, shadow, and
    // border and radius on every side (or text colour and shadow, for
    // relief) instead of losing to them in the stylesheet's order. It
    // replaces only what is named before it: a class that follows the part
    // in the slot string survives. `carved` and `seam` draw only an edge,
    // so they keep a tinted background; `stamp` sets a whole label's type.
    // Modifiers (`k-xs`, `slot-pill`, `led-warn` …) only set custom
    // properties and belong to no group. test/docs/design-parts.test.ts keeps
    // these lists equal to the parts the stylesheets declare.
    tv: {
      twMergeConfig: {
        extend: {
          classGroups: {
            'depth': ['k', 'unit', 'plaque', 'slot', 'lcd', 'bar', 'code-plate'],
            'depth-edge': ['carved', 'seam'],
            'relief': ['cut', 'cut-sm', 'emb', 'emb-sm', 'engr', 'engr-lt'],
            'label': ['stamp'],
          },
          conflictingClassGroups: {
            'depth': ['bg-color', 'bg-image', 'shadow', 'shadow-color', 'inset-shadow', 'inset-shadow-color', 'ring-w', 'ring-color', 'inset-ring-w', 'backdrop-blur', ...RADIUS, ...BORDER],
            'depth-edge': ['shadow', 'shadow-color', 'inset-shadow', 'inset-shadow-color', 'ring-w', 'ring-color', 'inset-ring-w'],
            'relief': ['text-color', 'text-shadow', 'text-shadow-color'],
            'label': ['font-family', 'font-size', 'font-weight', 'font-stretch', 'tracking', 'text-transform', 'text-color', 'leading'],
          },
        },
      },
    },
    // The docs chrome on the parts (design.md §Chrome map), through Nuxt
    // UI's slots rather than CSS selectors. NOTE: never override
    // `commandPalette.slots.input` or `contentNavigation.slots.*` without
    // copying Docus's own strings first — defu REPLACES same-key strings.
    header: { slots: { root: 'bar' } },
    pageHeader: {
      slots: { title: 'font-display font-semibold tracking-[0.015em] cut-sm' },
    },
    contentToc: {
      slots: { trigger: 'engr uppercase tracking-[0.08em] text-xs' },
    },
    contentSearchButton: { slots: { base: 'slot slot-pill' } },
    contentNavigation: {
      slots: {
        // Docus's string, kept.
        linkLeadingIcon: 'size-4 mx-0.5',
        // Docus hides the trailing slot; the sidebar's groups collapse, so
        // their chevrons show, and so does an Experimental badge.
        linkTrailing: 'ms-auto inline-flex gap-1.5 items-center',
      },
      // The page you are on sits in a milled pill.
      compoundVariants: [{ variant: 'link', active: true, class: { link: 'slot slot-pill' } }],
    },
    contentSurround: { slots: { link: 'plaque' } },
    footer: { slots: { root: 'seam' } },
    prose: {
      h1: { slots: { base: 'font-display font-semibold tracking-[0.015em] cut-sm' } },
      h2: { slots: { base: 'font-display font-semibold tracking-[0.01em] pb-2 rule-carved emb-sm' } },
      h3: { slots: { base: 'font-display font-medium tracking-[0.01em]' } },
      pre: { slots: { base: 'slot', header: 'code-plate' } },
      // On the colour variant, not `base`: tailwind-variants appends the
      // variant's border and background after a `base` override, so only a
      // variant entry lets the part replace them.
      code: { variants: { color: { neutral: 'slot slot-xs' } } },
      card: { slots: { base: 'plaque', title: 'font-display font-semibold emb-sm' } },
      // Shadow-only carve — the callout keeps its tinted bg → a pressed tinted well.
      callout: { slots: { base: 'carved rounded-[10px]' } },
      // Code-block filename / package-manager marks. Nuxt UI's default map
      // points every one of these at `vscode-icons`, whose glyphs are
      // full-colour vendor logos baked into a data-URI (orange pnpm #f9ad00,
      // red npm #c12127, blue TypeScript #007acc, a second green for Vue) —
      // they bypass `currentColor` and would put four more hues on a canvas
      // that has no brand colour and only three signals. `simple-icons` are
      // single-path marks that inherit `currentColor`, so the tabs stay
      // titanium. Keys are matched filename-first, then by extension, so the
      // dotfiles and bare package-manager tab names are listed explicitly;
      // anything unlisted falls back to Nuxt UI's `i-vscode-icons-file-type-*`
      // guess, so add the extension here when a new language appears.
      codeIcon: {
        'ts': 'i-simple-icons-typescript',
        'tsx': 'i-simple-icons-typescript',
        'mts': 'i-simple-icons-typescript',
        'js': 'i-simple-icons-javascript',
        'mjs': 'i-simple-icons-javascript',
        'jsx': 'i-simple-icons-javascript',
        'vue': 'i-simple-icons-vuedotjs',
        'md': 'i-simple-icons-markdown',
        'json': 'i-simple-icons-json',
        'css': 'i-lucide-palette',
        'ini': 'i-lucide-sliders-horizontal',
        'yml': 'i-lucide-file-code',
        'yaml': 'i-lucide-file-code',
        'npm': 'i-simple-icons-npm',
        'npx': 'i-simple-icons-npm',
        'pnpm': 'i-simple-icons-pnpm',
        'yarn': 'i-simple-icons-yarn',
        'bun': 'i-simple-icons-bun',
        'nuxt': 'i-simple-icons-nuxt',
        'nuxt.config.ts': 'i-simple-icons-nuxt',
        'nuxt.config.js': 'i-simple-icons-nuxt',
        'nuxt.schema.ts': 'i-simple-icons-nuxt',
        'package.json': 'i-simple-icons-npm',
        'tsconfig.json': 'i-simple-icons-typescript',
        '.npmrc': 'i-lucide-sliders-horizontal',
        '.env': 'i-lucide-file-key',
        '.env.local': 'i-lucide-file-key',
        '.env.example': 'i-lucide-file-key',
      },
    },
  },

  // `description` is SITE.description (shared/site.ts), which app config
  // cannot import; test/docs/homepage.test.ts keeps the two equal. No
  // `schema`: Docus would describe the homepage as a SoftwareApplication,
  // and Google lists that node as an invalid Software App item without the
  // `aggregateRating` or `review` an npm package has nobody to give. The
  // homepage's JSON-LD is the WebSite node.
  seo: {
    titleTemplate: '%s · Nuxt backend',
    title: 'Nuxt backend',
    description:
      'The all-in-one backend for client apps on Nuxt and Convex — sign-in with codes and passkeys, workspaces, plans and credits, email and notifications, AI jobs, files and an admin console, from one package.',
  },

  // The six docs tabs ride in the header (Docus's sub-navigation), and the
  // sidebar shows only the current tab's groups.
  navigation: {
    sub: 'header',
  },

  header: {
    title: 'nuxt-backend',
    logo: {
      light: '/logo-light.svg',
      dark: '/logo-dark.svg',
      alt: 'nuxt-backend',
    },
  },

  // No `socials` block: Docus's footer renders `socials.*` AND `github.url`
  // side by side, so declaring the repo in both put two identical octocats
  // next to each other. `github` stays — it also powers "Edit this page".
  // The same repository as REPOSITORY in shared/page-keys.ts (the Source
  // keys); app config cannot import it, and test/docs/page-header.test.ts
  // keeps the two equal.
  github: {
    url: 'https://github.com/qruto/nuxt-backend',
    branch: 'main',
    rootDir: 'website',
  },

  toc: {
    title: 'On this page',
    bottom: {
      title: 'Ecosystem',
      links: [
        {
          icon: 'i-simple-icons-nuxt',
          label: 'Nuxt docs',
          to: 'https://nuxt.com',
          target: '_blank',
        },
        {
          icon: 'i-simple-icons-convex',
          label: 'Convex docs',
          to: 'https://docs.convex.dev',
          target: '_blank',
        },
        {
          icon: 'i-lucide-shield-check',
          label: 'Better Auth docs',
          to: 'https://www.better-auth.com',
          target: '_blank',
        },
      ],
    },
  },
})
