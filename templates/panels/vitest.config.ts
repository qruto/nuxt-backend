import { defineConfig } from 'vitest/config'
import { defineVitestProject } from '@nuxt/test-utils/config'
import { backendVitest } from 'nuxt-backend/test-utils'

// Two projects: the backend functions on convex-test in the edge runtime, as
// the deployment runs them, and the pages over the mock backend in Nuxt.
// The browser run is Playwright's (playwright.config.ts).
// backendVitest() in each: it lets nuxt-backend/test run from the installed
// package, and puts the mock backend under the pages.
export default defineConfig({
  test: {
    projects: [
      {
        plugins: [backendVitest()],
        test: {
          name: 'backend',
          include: ['backend/**/*.test.ts'],
          environment: 'edge-runtime',
        },
      },
      await defineVitestProject({
        plugins: [backendVitest()],
        test: {
          name: 'app',
          include: ['test/app/**/*.test.ts'],
          environment: 'nuxt',
          environmentOptions: { nuxt: { domEnvironment: 'happy-dom' } },
        },
      }),
    ],
  },
})
