import type { Domain, DomainRecords, DomainRegion, Resend } from 'resend'
import type { EmailSyncLogEntry } from './sync.js'

// The senders' domains at the provider, for `email sync`: a domain the
// account lacks is added, and one that is not verified comes back with what
// its owner still has to do at their DNS host. Most hosts take the records
// through a Domain Connect link: the owner signs in there and approves them.
// For the others, the records themselves come back.

/** The provider's own domain, whose test sender (`onboarding@resend.dev`) needs no domain of yours. */
const PROVIDER_DOMAIN = 'resend.dev'

/** One DNS record the provider still looks for. */
export interface EmailDnsRecord {
  type: string
  name: string
  value: string
  priority?: number
}

/** What verifies a domain: links that add its records at its DNS host, or the records to add by hand. */
export type EmailDomainDns = { host: string, links: string[] } | { records: EmailDnsRecord[] }

/** A sender's domain after the sync: its status at the provider and, until it is verified, what verifies it. */
export interface SenderDomain {
  region: string | null
  status?: string
  dns?: EmailDomainDns
}

/** What the sync of one domain works with. */
export interface SenderDomainSync {
  resend: Resend
  dryRun: boolean
  /** The account's domains, or `null` when they could not be read: nothing is added then. */
  held: readonly Domain[] | null
  /** `EMAIL_REGION`: where a domain added now sends from. The provider cannot change it later. */
  region: string | undefined
}

/** The records not in place yet. */
function missingRecords(records: readonly DomainRecords[]): EmailDnsRecord[] {
  return records.filter(record => record.status !== 'verified').map(record => ({
    type: record.type,
    name: record.name,
    value: record.value,
    ...('priority' in record && record.priority !== undefined ? { priority: record.priority } : {}),
  }))
}

/** What verifies a domain: the links its DNS host takes the records through, else the records (`known`, or read now). */
async function domainDns(resend: Resend, id: string, known?: readonly DomainRecords[]): Promise<EmailDomainDns | undefined> {
  const { data: connect } = await resend.domains.getConnectLink(id)
  if (connect?.supported && connect.links.length > 0) return { host: connect.dns_provider, links: connect.links.map(link => link.url) }
  const records = known ?? (await resend.domains.get(id)).data?.records
  return records && { records: missingRecords(records) }
}

/**
 * Ask the provider to look for the records, when it is not looking: it
 * never started, or it gave up after three days. A domain that sends with
 * one record missing is left alone, since a check marks it pending again.
 */
async function startVerifying(resend: Resend, { id, status }: Pick<Domain, 'id' | 'status'>): Promise<string> {
  if (status !== 'not_started' && status !== 'failed') return status
  const asked = await resend.domains.verify(id)
  return asked.error ? status : 'pending'
}

/** A domain the account lacks: added, unless on a dry run. A refusal (the plan's domain limit, most often) leaves the rest of the sync to run. */
async function addDomain({ resend, dryRun, region }: SenderDomainSync, name: string, parent: Domain | undefined): Promise<{ entry: EmailSyncLogEntry, domain: SenderDomain }> {
  const at = region ?? parent?.region
  const absent: SenderDomain = { region: parent?.region ?? null, status: 'absent' }
  if (dryRun) return { entry: { action: 'would-create', kind: 'domain', key: name }, domain: absent }
  const { data: made, error } = await resend.domains.create({ name, ...(at ? { region: at as DomainRegion } : {}) })
  if (!made) return { entry: { action: 'drift', kind: 'domain', key: name, note: `not added: ${error?.message ?? 'no answer'}` }, domain: absent }
  const dns = await domainDns(resend, made.id, made.records)
  return {
    entry: { action: 'created', kind: 'domain', key: name, id: made.id },
    domain: { region: made.region, status: await startVerifying(resend, made), ...(dns ? { dns } : {}) },
  }
}

/**
 * One sender's domain at the provider: found or added, with what verifies it
 * while it is not. The provider sends from a domain it verified by that very
 * name, so a verified parent does not count, except for its region.
 */
export async function syncSenderDomain(sync: SenderDomainSync, name: string): Promise<{ entry?: EmailSyncLogEntry, domain: SenderDomain }> {
  const { resend, dryRun, held } = sync
  const parent = held?.find(domain => name.endsWith(`.${domain.name.toLowerCase()}`))
  if (!held || name === PROVIDER_DOMAIN) return { domain: { region: null } }
  const found = held.find(domain => domain.name.toLowerCase() === name)
  if (!found) return addDomain(sync, name, parent)
  const entry: EmailSyncLogEntry = { action: 'exists', kind: 'domain', key: name, id: found.id }
  if (found.status === 'verified') return { entry, domain: { region: found.region, status: found.status } }
  const dns = await domainDns(resend, found.id)
  const status = dryRun ? found.status : await startVerifying(resend, found)
  return { entry, domain: { region: found.region, status, ...(dns ? { dns } : {}) } }
}
