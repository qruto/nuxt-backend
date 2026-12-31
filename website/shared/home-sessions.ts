/**
 * The sessions the homepage's coding agent plays (components/home/agent/Session.vue):
 * what a person asks for, the task skill such a request takes, the file it
 * changes, the lines it writes there, which are the docs' own, and the check it
 * runs. test/docs/homepage.test.ts holds the skill to the package's, the lines
 * to a docs page, and the check to a capability the doctor has findings for.
 */
interface HomeSession {
  key: string
  icon: string
  asked: string
  skill: string
  file: string
  wrote: readonly string[]
  check: string
  done: string
}

export const SESSIONS = [
  {
    key: 'Sell a plan',
    icon: 'i-pixelarticons-credit-card',
    asked: 'Sell a Studio plan with 400 credits a month',
    skill: 'billing',
    file: 'backend/billing.catalog.ts',
    wrote: ['studio: {', '  name: \'Studio\',', '  prices: { month: 1200, year: 12000 },', '  credits: { meter: \'credits\', units: 400 },', '},'],
    check: 'doctor --only billing',
    done: 'Studio is on your pricing page. Everyone on it gets their credits each month.',
  },
  {
    key: 'Stream an answer',
    icon: 'i-pixelarticons-sparkles',
    asked: 'Answer questions with AI, and charge credits for it',
    skill: 'ai',
    file: 'backend/answers.ts',
    wrote: ['export const { start, body } = backend.ai.stream({', '  name: \'answer\',', '  meter: \'credits\',', '  model: \'openai/gpt-5-mini\',', '  args: { prompt: v.string() },'],
    check: 'doctor --only ai',
    done: 'The answer comes in as it is written, and only a finished one is charged.',
  },
  {
    key: 'Send an email',
    icon: 'i-pixelarticons-mail',
    asked: 'Email people when their strip is ready',
    skill: 'email',
    file: 'backend/strips.ts',
    wrote: ['await backend.email.send(ctx, {', '  to: ctx.user.email,', '  subject: \'Your strip is ready\',', '  text: \'Open it from your studio.\',', '})'],
    check: 'doctor --only email',
    done: 'It goes out in your brand, and tries again if the provider is busy.',
  },
  {
    key: 'Open to a few',
    icon: 'i-pixelarticons-flag',
    asked: 'Show the new editor to a few people first',
    skill: 'ship',
    file: 'backend/editor.ts',
    wrote: ['handler: async (ctx, { body }) => {', '  await backend.flags.requireFlag(ctx, \'newEditor\')', '  await ctx.db.insert(\'drafts\', { userId: ctx.user.id, body })', '  return null', '},'],
    check: 'doctor',
    done: 'The editor is off for everyone until you open it in the admin console.',
  },
] as const satisfies readonly HomeSession[]
