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
    // push from config.generated.ts, which the module writes from this file. App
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
    // The operating system's scheme, with no toggle.
    colorMode: '',
  },

  ui: {
    colors: {
      // No brand colour. The site speaks in three status signals — green (go /
      // ok / live / primary action), yellow (attention / idle / secondary /
      // experimental), red (danger / error / destructive) — on bare metal.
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
    // The icons are drawn in pixels, as the screens' own are (Pixelarticons):
    // here the ones Nuxt UI and Docus draw by themselves. The set has no arrow
    // for a link that leaves the site but the boxed one.
    icons: {
      arrowDown: 'i-pixelarticons-arrow-down',
      arrowLeft: 'i-pixelarticons-arrow-left',
      arrowRight: 'i-pixelarticons-arrow-right',
      arrowUp: 'i-pixelarticons-arrow-up',
      caution: 'i-pixelarticons-warning-diamond',
      check: 'i-pixelarticons-check',
      chevronDown: 'i-pixelarticons-chevron-down',
      chevronLeft: 'i-pixelarticons-chevron-left',
      chevronRight: 'i-pixelarticons-chevron-right',
      chevronUp: 'i-pixelarticons-chevron-up',
      close: 'i-pixelarticons-close',
      copy: 'i-pixelarticons-copy',
      copyCheck: 'i-pixelarticons-check',
      external: 'i-pixelarticons-external-link',
      hash: 'i-pixelarticons-hash',
      info: 'i-pixelarticons-circle-info',
      menu: 'i-pixelarticons-menu',
      search: 'i-pixelarticons-search',
      success: 'i-pixelarticons-checkbox-on',
      tip: 'i-pixelarticons-lightbulb',
      warning: 'i-pixelarticons-warning-diamond',
    },
    // The parts (assets/css/depth.css, console.css) are Tailwind utilities,
    // so in a Nuxt UI slot string they meet the component's own classes. A
    // part's class group conflicts with what the part draws, so the part,
    // named last, replaces the component's background, ring, shadow, and
    // border and radius on every side (or text colour and shadow, for
    // relief) instead of losing to them in the stylesheet's order. It
    // replaces only what is named before it: a class that follows the part
    // in the slot string survives. `carved` and `seam` draw only an edge,
    // so they keep a tinted background, and `rule-carved` is the line under
    // something, in place of its border; `stamp` sets a whole label's type.
    // Modifiers (`k-xs`, `slot-pill`, `led-warn` …) only set custom
    // properties and belong to no group. test/docs/design-parts.test.ts keeps
    // these lists equal to the parts the stylesheets declare.
    tv: {
      twMergeConfig: {
        extend: {
          classGroups: {
            'depth': ['k', 'unit', 'plaque', 'bank', 'slot', 'lcd', 'socket', 'bar', 'code-plate', 'digit'],
            'depth-edge': ['carved', 'seam'],
            'depth-cut': ['rule-carved'],
            'relief': ['emb', 'emb-sm', 'engr', 'engr-lt'],
            'label': ['stamp'],
          },
          conflictingClassGroups: {
            'depth': ['bg-color', 'bg-image', 'shadow', 'shadow-color', 'inset-shadow', 'inset-shadow-color', 'ring-w', 'ring-color', 'inset-ring-w', 'backdrop-blur', ...RADIUS, ...BORDER],
            'depth-edge': ['shadow', 'shadow-color', 'inset-shadow', 'inset-shadow-color', 'ring-w', 'ring-color', 'inset-ring-w'],
            'depth-cut': ['shadow', 'shadow-color', 'ring-w', 'ring-color', ...BORDER],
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
    header: { slots: { root: 'bar', container: 'px-(--gutter) sm:px-(--gutter) lg:px-(--gutter)' } },
    // One margin for the whole site (tokens.css §Space), so the header stands over the page's edges.
    container: { base: 'px-(--gutter) sm:px-(--gutter) lg:px-(--gutter)' },
    // A menu is a small screen that opens out of its key (`menu`).
    dropdownMenu: {
      slots: {
        content: 'lcd menu [--lcd-r:var(--r)] [--lcd-cast:0_12px_32px_light-dark(rgb(9_74_38/0.2),rgb(2_12_7/0.5))] min-w-44 flex flex-col origin-(--reka-dropdown-menu-content-transform-origin) max-h-(--reka-dropdown-menu-content-available-height) data-[state=open]:animate-[menu-in_220ms_var(--ease-out)] data-[state=closed]:animate-[menu-out_120ms_var(--ease-out)]',
        viewport: 'relative divide-y-0 [&>*+*]:seam scroll-py-1 overflow-y-auto flex-1',
        label: 'stamp w-full flex items-center text-(--lcd-ink)!',
      },
      variants: { size: { md: { item: 'font-display text-base/5' } } },
    },
    // A page and its list of sections: the list wide enough for a heading,
    // the text narrow enough to read. The sidebar keeps one width, 16rem in
    // all: a fifth of the page left its names no room on a laptop. Below
    // `xl` the list is behind a key over the text (DocsAsideMobileBar.vue),
    // which takes its column.
    page: {
      compoundVariants: [
        { left: true, right: false, class: { root: 'lg:grid-cols-[repeat(2,6.25rem)_repeat(8,minmax(0,1fr))]' } },
        {
          left: false,
          right: true,
          class: {
            root: 'lg:max-xl:gap-0 xl:grid-cols-[repeat(8,minmax(0,1fr))_repeat(2,7rem)]',
            center: 'lg:max-xl:col-span-10',
            right: 'lg:max-xl:col-span-10 lg:max-xl:order-first',
          },
        },
      ],
    },
    pageHeader: {
      slots: { root: 'rule-carved', title: 'emb font-display leading-none sm:text-4xl' },
    },
    // A line between two things is a cut: dark, and light right below it.
    separator: {
      compoundVariants: [{ orientation: 'horizontal', color: 'neutral', class: { border: 'rule-carved' } }],
    },
    // The docs' tabs are places too, as the pages in the sidebar are.
    navigationMenu: {
      slots: { link: 'font-display text-base/5 place' },
      compoundVariants: [{ variant: 'pill', active: true, class: { link: 'place-at' } }],
      defaultVariants: { highlight: false },
    },
    breadcrumb: { slots: { link: 'font-display text-base/5' } },
    // A sheet that comes from an edge of a small screen stands off it on every
    // side: a slab in its whole frame, over a page gone dark.
    drawer: {
      slots: { overlay: 'bg-(--veil)', title: 'font-display text-lg/6 emb-sm', handle: 'bg-(--edge-hi)!' },
      variants: { inset: { true: { content: 'unit unit-float fixed! rounded-(--r-lg)' } } },
      compoundVariants: [
        { direction: 'bottom', inset: true, class: { content: 'inset-x-2.5 bottom-[max(0.625rem,env(safe-area-inset-bottom))]' } },
        { direction: 'left', inset: true, class: { content: 'inset-y-2.5 left-2.5' } },
        { direction: 'right', inset: true, class: { content: 'inset-y-2.5 right-2.5' } },
      ],
    },
    // Whatever stands over the page leaves the same page behind it.
    modal: { variants: { overlay: { true: { overlay: 'bg-(--veil)' } } } },
    contentToc: {
      slots: {
        trigger: 'font-display text-base/5 emb-sm',
        link: 'transition-[color,translate] duration-200 hover:translate-x-1',
        // Its box cuts what leaves it: room for the light of the line below.
        content: '-mx-5 px-5 -my-4 py-4',
        // The part of the page on screen, lit on the list's own line.
        indicatorActive: 'mt-4 w-[3px]! -translate-x-px strip strip-v',
      },
      // Nuxt UI masks the other variant's line to 1px, light and all.
      defaultVariants: { highlightVariant: 'straight' },
    },
    // The docs assistant's panel: its field is a well, and what sends a key.
    chatPrompt: { slots: { root: 'slot m-3 w-auto flex-1 py-3' } },
    chatPromptSubmit: { slots: { base: 'k k-go k-xs text-(--go-ink)' } },
    contentNavigation: {
      slots: {
        link: 'font-display text-base/5 place',
        // Docus's string, at the pixel icons' own size: 18px, three quarters
        // of their grid, is a whole number of pixels on a dense screen.
        linkLeadingIcon: 'size-4.5 mx-px',
        // Docus hides the trailing slot; the sidebar's groups collapse, so
        // their chevrons show, and so does an Experimental badge.
        linkTrailing: 'ms-auto inline-flex gap-1.5 items-center',
        // A name too long for its line takes a second one.
        linkTitle: 'text-clip text-pretty',
      },
      // The page you are on is sunk in the plate, and nothing runs beside it.
      compoundVariants: [{ variant: 'link', active: true, class: { link: 'place-at' } }],
      defaultVariants: { highlight: false },
    },
    pageLinks: { slots: { title: 'font-display text-base/5 emb-sm', link: 'font-display text-base/5', linkLeadingIcon: 'size-4.5' } },
    contentSurround: { slots: { link: 'plaque', linkTitle: 'font-display text-lg/6 emb-sm' } },
    footer: { slots: { root: 'seam' } },
    // The page that is not there: its number on a small screen, its title
    // raised as every page's, and the way home a GO key.
    error: {
      slots: {
        statusCode: 'lcd px px-big mb-7 px-6 pt-4 pb-3 text-7xl leading-[0.8] [--lcd-r:var(--r-lg)]',
        statusMessage: 'mt-0 font-display emb',
        links: '[&>button]:k [&>button]:k-go',
      },
    },
    // Tabs are keys in one well: the chosen one stands up and lights. Drawn
    // on the tab itself, not on Nuxt UI's indicator, which a page served
    // without JavaScript does not have yet.
    tabs: {
      compoundVariants: [{
        orientation: 'horizontal',
        variant: 'link',
        class: {
          list: 'slot slot-pill mb-0 w-fit self-start max-w-full gap-1 overflow-x-auto overscroll-x-contain p-1',
          indicator: 'hidden',
          trigger: 'rounded-full px-4 font-display text-base/5 data-[state=active]:plaque data-[state=active]:text-(--ok) after:hidden!',
        },
      }],
    },
    prose: {
      h1: { slots: { base: 'emb font-display leading-none' } },
      h2: { slots: { base: 'font-display text-[1.65rem]/8 pb-2 rule-carved emb-sm relative after:absolute after:start-0 after:-bottom-0.5 after:h-[3px] after:w-9 after:strip' } },
      h3: { slots: { base: 'font-display text-[1.35rem]/7 emb-sm' } },
      h4: { slots: { base: 'font-display text-lg/6 emb-sm' } },
      hr: { base: 'border-0 rule-carved' },
      accordion: { slots: { item: 'rule-carved last:border-b-0 last:shadow-none', trigger: 'font-display text-lg/6' } },
      // Code is on a screen, like everything the package prints, under a
      // plate of the same colour with its file's name.
      // The screen is positioned and comes after its copy button, so the button is lifted over it.
      // While the button shows its tick it cannot be pressed.
      pre: { slots: { base: 'lcd lcd-page [--lcd-r:var(--r)] [--lcd-rim:2px] text-(--lcd-ink)', header: 'code-plate', filename: 'wrap-anywhere', copy: 'z-1 has-[[class*=copy-check]]:pointer-events-none' } },
      codeGroup: { slots: { list: 'code-plate', indicator: 'slot slot-xs' } },
      // A step's number is a digit on a small screen of its own.
      steps: {
        variants: {
          level: {
            2: '[&>h2]:before:digit [&>h2]:before:size-8 [&>h2]:before:text-xl [&>h2]:before:font-bold',
            3: '[&>h3]:before:digit [&>h3]:before:size-8 [&>h3]:before:text-xl [&>h3]:before:font-bold',
            4: '[&>h4]:before:digit [&>h4]:before:size-8 [&>h4]:before:text-xl [&>h4]:before:font-bold',
          },
        },
      },
      // A table is a plate: its head stamped, a hairline between rows, and
      // the row under the pointer lit.
      table: { slots: { root: 'unit overscroll-x-contain [--r-lg:var(--r)]', base: 'rounded-none' } },
      thead: { base: 'bg-transparent' },
      tr: { base: '[&>td]:transition-colors [&:hover>td]:bg-(--ok-lit)/7 [&:last-child>td]:border-b-0 [&:last-child>td]:shadow-none' },
      th: { base: 'border-0 first:border-s-0 rule-carved font-display text-base/5 text-(--ink)' },
      td: { base: 'border-0 first:border-s-0 rule-carved' },
      // Inline, where Nuxt UI draws a block: a line may break after a block
      // whatever follows it, and a comma or a full stop after a name began
      // the next line. A name cut in two has a whole chip on each line. In a
      // table's first column on a phone a lone name stays a block, for the
      // width app.css gives it.
      // The part is on the colour variant, not `base`: tailwind-variants
      // appends the variant's border and background after a `base` override,
      // so only a variant entry lets the part replace them.
      code: {
        base: 'inline box-decoration-clone max-sm:[td:first-child>&:only-child]:inline-block',
        variants: { color: { neutral: 'slot slot-xs' } },
      },
      card: { slots: { base: 'plaque', title: 'font-display text-lg/6 emb-sm' } },
      // Shadow-only carve: the callout keeps its tinted ground, a pressed
      // well with a tube at its edge lit in the callout's own signal.
      callout: {
        slots: { base: 'carved rounded-[10px] ps-7 before:absolute before:inset-y-3 before:start-3 before:w-[3px] before:strip before:strip-v' },
        variants: { color: { primary: { base: 'led-ok' }, success: { base: 'led-ok' }, secondary: { base: 'led-warn' }, info: { base: 'led-warn' }, warning: { base: 'led-warn' }, error: { base: 'led-err' } } },
      },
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
        'css': 'i-pixelarticons-colors-swatch',
        'ini': 'i-pixelarticons-sliders-horizontal',
        'yml': 'i-pixelarticons-file-text',
        'yaml': 'i-pixelarticons-file-text',
        'npm': 'i-simple-icons-npm',
        'npx': 'i-simple-icons-npm',
        'pnpm': 'i-simple-icons-pnpm',
        'yarn': 'i-simple-icons-yarn',
        'bun': 'i-simple-icons-bun',
        'deno': 'i-simple-icons-deno',
        'aube': 'i-pixelarticons-sun-alt',
        'nub': 'i-pixelarticons-package',
        'upm': 'i-simple-icons-unjs',
        'nuxt': 'i-simple-icons-nuxt',
        'nuxt.config.ts': 'i-simple-icons-nuxt',
        'nuxt.config.js': 'i-simple-icons-nuxt',
        'nuxt.schema.ts': 'i-simple-icons-nuxt',
        'package.json': 'i-simple-icons-npm',
        'eslint.config.js': 'i-simple-icons-eslint',
        'eslint.config.mjs': 'i-simple-icons-eslint',
        'eslint.config.ts': 'i-simple-icons-eslint',
        'tsconfig.json': 'i-simple-icons-typescript',
        '.npmrc': 'i-pixelarticons-sliders-horizontal',
        '.env': 'i-pixelarticons-key',
        '.env.local': 'i-pixelarticons-key',
        '.env.example': 'i-pixelarticons-key',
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
      'The all-in-one backend for client apps on Nuxt and Convex. Sign-in with codes and passkeys, workspaces, plans and credits, email and notifications, AI jobs, files and an admin console, from one package.',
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
          icon: 'i-pixelarticons-shield',
          label: 'Better Auth docs',
          to: 'https://www.better-auth.com',
          target: '_blank',
        },
      ],
    },
  },
})
