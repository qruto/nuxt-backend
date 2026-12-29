// THE AGENT INSTALL PROMPT: the text the Installation page and the README show
// in a ```text fence (test/docs/agent-prompt.test.ts keeps them the same).
// shared/agent-links.ts holds the links that hand it to an agent, apart, since
// the homepage shows the text alone. It installs the package's skill, whose
// references/install.md is the install guide; `skills add -y` puts it under
// .agents/skills/.
export const AGENT_PROMPT = [
  'Install nuxt-backend, the backend for client apps on Nuxt and Convex, in this project:',
  'run `npx -y skills@1.7.0 add https://nuxt-backend.dev --skill nuxt-backend -y`,',
  'then follow .agents/skills/nuxt-backend/references/install.md.',
].join('\n')
