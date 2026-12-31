// Who the sample data (sample.ts) puts in Panels: an account for each side of
// the app you may want to see. Every address is a test inbox of Resend's
// (`delivered+<name>@resend.dev`), so no mail ever reaches a person. Change
// them as you like: loading again adds what is new and keeps the rest.

/** A strip of the sample's: `ready` ones are drawn, a `queued` one stopped before it was. */
interface SampleStrip {
  idea: string
  status: 'ready' | 'queued'
  captions?: string[]
  /** The key of the person who reported it. */
  reportedBy?: string
}

export interface SamplePerson {
  key: string
  name: string
  email: string
  /** What to look at as this person. */
  see: string
  /** What to buy as this person, with the test card, once billing is connected. */
  buy?: string
  /** The app-wide role: an administrator opens /admin. */
  role?: 'admin'
  /** Signs in with a passkey alone: a code asked for it is never sent. */
  passkeyOnly?: boolean
  /** The language the emails to this person are written in. */
  locale?: string
  /** The name of a team workspace this person owns, in place of a personal one. */
  workspace?: string
  /** The person whose workspace this one is a member of. */
  joins?: string
  strips?: SampleStrip[]
  /** Notes in the writers' room, for the helper to read. */
  notes?: { title: string, text: string }[]
  /** The answer to "How did you hear about us?". */
  source?: string
}

/** In the order they are made: whoever joins a workspace comes after its owner. */
export const PEOPLE: readonly SamplePerson[] = [
  {
    key: 'owner',
    name: 'Olive Owner',
    email: 'delivered+owner@resend.dev',
    see: 'A team, Acme, with a drawn strip, its notification, and two notes in the writers\' room.',
    buy: 'Studio on /pricing: 400 credits a month, and strips that start first.',
    workspace: 'Acme',
    strips: [{ idea: 'Two pigeons open a café', status: 'ready', captions: ['The pigeons hang a sign: open.', 'The first customer orders crumbs.', 'Business is booming on the windowsill.'] }],
    notes: [
      { title: 'Pip and Coo', text: 'Pip and Coo are the two pigeons who run the café. Pip is in a hurry, forgets every order and says sorry by giving cake away. Coo is calm, counts the crumbs each evening and never laughs, except at the hat Pip wears on Sundays.' },
      { title: 'The windowsill café', text: 'The café is on a windowsill on the third floor, above a noisy bakery. It has four bottle caps for tables. When the baker opens the window, everything slides to the left, so regular customers sit on the right.' },
    ],
  },
  {
    key: 'member',
    name: 'Milo Member',
    email: 'delivered+member@resend.dev',
    see: 'A member of Acme: the same strips, plan and credits, and no billing to manage.',
    joins: 'owner',
    strips: [{ idea: 'The office plant plots a takeover', status: 'queued' }],
  },
  {
    key: 'admin',
    name: 'Ada Admin',
    email: 'delivered+admin@resend.dev',
    see: 'The admin console on /admin: people, reports, the queue, costs, flags.',
    role: 'admin',
  },
  {
    key: 'free',
    name: 'Fern Free',
    email: 'delivered+free@resend.dev',
    see: 'The free plan, with 30 credits: enough to draw one strip. Another strip of theirs was reported.',
    strips: [{ idea: 'A snail enters a marathon', status: 'ready', captions: ['The snail laces up.', 'Everyone else has gone home.', 'A personal best, by a week.'], reportedBy: 'owner' }],
    source: 'podcast',
  },
  {
    key: 'giver',
    name: 'Gus Giver',
    email: 'delivered+giver@resend.dev',
    see: 'Someone about to buy: orders, invoices and gifts start empty.',
    buy: '100 credits on /pricing, then a pack for delivered+recipient@resend.dev on /gifts.',
  },
  {
    key: 'recipient',
    name: 'Rita Recipient',
    email: 'delivered+recipient@resend.dev',
    see: 'The gift, once Gus Giver has paid for it. Emails to Rita are in German.',
    locale: 'de',
  },
  {
    key: 'passkeyAdmin',
    name: 'Pia Passkey',
    email: 'delivered+passkeyadmin@resend.dev',
    see: 'Nobody signs in as Pia: only a passkey opens this account, and it has none. The admin console shows it.',
    role: 'admin',
    passkeyOnly: true,
  },
  {
    key: 'leaving',
    name: 'Lee Leaving',
    email: 'delivered+leaving@resend.dev',
    see: 'An account to export and delete. Load the sample data again to bring it back.',
  },
]
