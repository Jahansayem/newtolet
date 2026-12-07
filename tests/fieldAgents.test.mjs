import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  FIELD_AGENT_EVENT_LABELS,
  FIELD_AGENT_STATUS_META,
  addArea,
  formatArea,
  getFieldAgentErrorCode,
  getTrustBand,
  maskDigits,
  normalizeBdPhone,
  normalizeNid,
  normalizeReferralCode,
  removeArea,
  suspensionDaysLeft,
  validateAgentApplication,
} from '../src/lib/fieldAgents.js'
import { PERMISSIONS, ROLE_PERMISSIONS } from '../src/lib/adminPermissions.js'

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8')
const migration = read('../supabase/migrations/20261210090000_field_agents.sql')
const rollback = read('../scripts/deploy/supabase-selfhost/rollback-field-agents.sql')

const quoted = (list) => [...list.matchAll(/'([a-z0-9_]+)'/g)].map((match) => match[1])

test('phone numbers are normalised to the stored 01XXXXXXXXX form', () => {
  assert.equal(normalizeBdPhone('01712345678'), '01712345678')
  assert.equal(normalizeBdPhone('+880 1712-345678'), '01712345678')
  assert.equal(normalizeBdPhone('8801712345678'), '01712345678')
  for (const bad of ['', null, '1712345678', '01212345678', '0171234567', 'abc']) {
    assert.equal(normalizeBdPhone(bad), null, String(bad))
  }
})

test('an NID has 10, 13 or 17 digits', () => {
  assert.equal(normalizeNid('1234567890'), '1234567890')
  assert.equal(normalizeNid('1234 5678 90123'), '1234567890123')
  assert.equal(normalizeNid('12345678901234567'), '12345678901234567')
  for (const bad of ['', '123456789', '12345678901', '12345678901234', 'abcdefghij']) {
    assert.equal(normalizeNid(bad), null, bad)
  }
})

test('a referral code is optional, but a typed one must look like a code', () => {
  assert.equal(normalizeReferralCode(''), '')
  assert.equal(normalizeReferralCode('  abcdef2 '), 'ABCDEF2')
  assert.equal(normalizeReferralCode('B234567'), null)
  assert.equal(normalizeReferralCode('A0IL111'), null)
})

test('a whole district replaces its sub-districts, and covers later ones', () => {
  let areas = addArea([], { district: 'Dhaka', upazila: 'Mirpur' })
  areas = addArea(areas, { district: 'Dhaka', upazila: 'Mirpur' })
  areas = addArea(areas, { district: 'Dhaka', upazila: 'Savar' })
  assert.equal(areas.length, 2)
  areas = addArea(areas, { district: 'Dhaka', upazila: '' })
  assert.deepEqual(areas, [{ district: 'Dhaka', upazila: '' }])
  assert.equal(addArea(areas, { district: 'Dhaka', upazila: 'Dhamrai' }).length, 1)
  assert.deepEqual(removeArea(areas, { district: 'Dhaka', upazila: '' }), [])
  assert.equal(formatArea({ district: 'Dhaka', upazila: 'Mirpur' }), 'Mirpur, Dhaka')
  assert.equal(formatArea({ district: 'Dhaka', upazila: '' }), 'All of Dhaka')
})

test('the application form reports each missing field', () => {
  const empty = validateAgentApplication({})
  assert.equal(empty.valid, false)
  assert.deepEqual(Object.keys(empty.errors).sort(), ['areas', 'fullName', 'nidFront', 'nidNumber', 'payoutMethod', 'payoutNumber', 'selfie'])

  const good = validateAgentApplication({
    fullName: '  Rahim   Uddin ',
    nidNumber: '1234567890',
    payoutMethod: 'bkash',
    payoutNumber: '+8801712345678',
    areas: [{ district: 'Dhaka', upazila: 'Mirpur' }],
    referralCode: '',
    nidFront: {},
    selfie: {},
  })
  assert.equal(good.valid, true)
  assert.deepEqual(good.values, {
    fullName: 'Rahim Uddin',
    nidNumber: '1234567890',
    payoutMethod: 'bkash',
    payoutNumber: '01712345678',
    areas: [{ district: 'Dhaka', upazila: 'Mirpur' }],
    referralCode: null,
  })
})

test('trust bands follow the PRD thresholds', () => {
  assert.equal(getTrustBand(100).key, 'good')
  assert.equal(getTrustBand(80).key, 'good')
  assert.equal(getTrustBand(79).key, 'warning')
  assert.equal(getTrustBand(50).key, 'warning')
  assert.equal(getTrustBand(49).key, 'low')
  assert.equal(getTrustBand(undefined).key, 'unknown')
})

test('small display helpers', () => {
  assert.equal(maskDigits('01712345678'), '********678')
  assert.equal(getFieldAgentErrorCode({ message: 'FIELD_AGENT_NID_TAKEN: This NID is already registered.' }), 'NID_TAKEN')
  assert.equal(getFieldAgentErrorCode({ message: 'Failed to fetch' }), null)
  const now = Date.parse('2026-12-10T00:00:00Z')
  assert.equal(suspensionDaysLeft('2026-12-12T12:00:00Z', now), 3)
  assert.equal(suspensionDaysLeft('2026-12-09T00:00:00Z', now), 1)
  assert.equal(suspensionDaysLeft(null, now), null)
})

test('statuses and history kinds match the database checks', () => {
  const statuses = /status text not null default 'pending' check \(status in \(([^)]+)\)\)/.exec(migration)
  assert.deepEqual(quoted(statuses[1]).sort(), Object.keys(FIELD_AGENT_STATUS_META).sort())
  // Later migrations replace the phase 1 list of history kinds with a longer one; the last is the trust migration.
  const kinds = /add constraint field_agent_events_kind_check check \(kind in \(([^)]+)\)\)/.exec(
    read('../supabase/migrations/20261214090000_field_agent_trust_ads.sql'))
  assert.deepEqual(quoted(kinds[1]).sort(), Object.keys(FIELD_AGENT_EVENT_LABELS).sort())
  const phaseOneKinds = /kind text not null check \(kind in \(([^)]+)\)\)/.exec(migration)
  for (const kind of quoted(phaseOneKinds[1])) assert.ok(FIELD_AGENT_EVENT_LABELS[kind], kind)
})

test('every error code the database raises has a FIELD_AGENT_ prefix the portal can read', () => {
  const codes = new Set([...migration.matchAll(/'FIELD_AGENT_([A-Z_]+): /g)].map((match) => match[1]))
  assert.ok(codes.size >= 10)
  for (const code of codes) assert.equal(getFieldAgentErrorCode({ message: `FIELD_AGENT_${code}: text` }), code)
})

test('the permission seed matches src/lib/adminPermissions.js', () => {
  const seedSql = `${migration}\n${read('../supabase/migrations/20261213090000_field_agent_payouts.sql')}`
  const seeded = [...seedSql.matchAll(/\('([a-z_]+)', '(agents\.[a-z]+)'\)/g)].map((match) => `${match[1]}:${match[2]}`).sort()
  const mirrored = Object.entries(ROLE_PERMISSIONS)
    .flatMap(([role, permissions]) => permissions.filter((permission) => permission.startsWith('agents.')).map((permission) => `${role}:${permission}`))
    .sort()
  assert.deepEqual(seeded, mirrored)
  assert.equal(PERMISSIONS.AGENTS_VIEW, 'agents.view')
  assert.equal(PERMISSIONS.AGENTS_MANAGE, 'agents.manage')
})

test('every table has RLS, agents cannot read them directly, and the rollback drops everything', () => {
  const tables = [...migration.matchAll(/create table if not exists public\.([a-z_]+)/g)].map((match) => match[1])
  assert.deepEqual(tables.sort(), ['field_agent_areas', 'field_agent_events', 'field_agent_phone_otps', 'field_agents'])
  for (const table of tables) {
    assert.match(migration, new RegExp(`alter table public\\.${table} enable row level security`), table)
    assert.match(rollback, new RegExp(`drop table if exists public\\.${table};`), table)
  }
  // Every policy is an admin read; there is no policy on the OTP table at all.
  const policies = [...migration.matchAll(/create policy ([a-z_]+) on public\.([a-z_]+)\s+for (\w+)/g)]
  assert.equal(policies.length, 3)
  for (const [, name, table, command] of policies) {
    assert.match(name, /_admin_read$/)
    assert.notEqual(table, 'field_agent_phone_otps')
    assert.equal(command, 'select')
  }

  const functions = [...migration.matchAll(/create or replace function public\.([a-z_]+)\(/g)].map((match) => match[1])
  for (const name of functions) assert.match(rollback, new RegExp(`drop function if exists public\\.${name}\\(`), name)
})

test('the portal has the same text keys in Bangla and English, and a message for every error code', async () => {
  const { AGENT_PORTAL_COPY, translateAgentCopy, localizeDigits } = await import('../src/components/agent-portal/agentPortalCopy.js')
  const keys = (value, prefix = '') =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.entries(value).flatMap(([key, child]) => keys(child, prefix ? `${prefix}.${key}` : key))
      : [`${prefix}${Array.isArray(value) ? `[${value.length}]` : ''}`]
  assert.deepEqual(keys(AGENT_PORTAL_COPY.bn).sort(), keys(AGENT_PORTAL_COPY.en).sort())

  const allSql = ['20261210090000_field_agents', '20261211090000_field_agent_listings', '20261212090000_field_agent_leads', '20261213090000_field_agent_payouts', '20261214090000_field_agent_trust_ads']
    .map((name) => read(`../supabase/migrations/${name}.sql`))
    .join('\n')
  const codes = new Set([...allSql.matchAll(/'FIELD_AGENT_([A-Z_]+): /g)].map((match) => match[1]))
  for (const code of [...codes, 'UPLOAD_FAILED', 'UNKNOWN']) {
    assert.ok(AGENT_PORTAL_COPY.bn.errors[code], `bn ${code}`)
    assert.ok(AGENT_PORTAL_COPY.en.errors[code], `en ${code}`)
  }

  assert.equal(translateAgentCopy('en', 'phone.wrongCode', { left: 3 }), 'That code did not match. 3 tries left.')
  assert.equal(translateAgentCopy('bn', 'no.such.key'), 'no.such.key')
  assert.equal(localizeDigits('bn', 120), '১২০')
  assert.equal(localizeDigits('en', 120), '120')
})

test('the agents host keeps the referral code when it redirects to the portal', () => {
  const nginx = read('../scripts/deploy/nginx-newtolet-agents.conf')
  assert.match(nginx, /server_name agents\.DOMAIN;/)
  assert.match(nginx, /location = \/ \{\s+return 302 \/agent\/\$is_args\$args;/)
  assert.doesNotMatch(nginx, /admin/)
})

// ---------------------------------------------------------------------------
// Phase 2: listings and the ledger
// ---------------------------------------------------------------------------
const listingsMigration = read('../supabase/migrations/20261211090000_field_agent_listings.sql')
const listingsRollback = read('../scripts/deploy/supabase-selfhost/rollback-field-agent-listings.sql')

test('a ledger entry is void, paid, pending or payable, in that order of precedence', async () => {
  const { getLedgerEntryState, formatTaka, getListingWarnings } = await import('../src/lib/fieldAgents.js')
  const now = Date.parse('2026-12-11T12:00:00Z')
  assert.equal(getLedgerEntryState({ available_at: '2026-12-11T18:00:00Z' }, now), 'pending')
  assert.equal(getLedgerEntryState({ available_at: '2026-12-11T06:00:00Z' }, now), 'payable')
  assert.equal(getLedgerEntryState({ available_at: '2026-12-11T06:00:00Z', paid_at: '2026-12-11T08:00:00Z' }, now), 'paid')
  assert.equal(getLedgerEntryState({ available_at: '2026-12-11T18:00:00Z', voided_at: '2026-12-11T08:00:00Z' }, now), 'void')

  assert.equal(formatTaka(10), '৳10')
  assert.equal(formatTaka('1250'), '৳1,250')
  assert.equal(formatTaka(7.5), '৳7.50')
  assert.equal(formatTaka(-10), '-৳10')
  assert.equal(formatTaka(null), '৳0')

  assert.deepEqual(getListingWarnings({ photo_count: 4, has_map_pin: true, duplicate_phone_count: 0 }), [])
  assert.deepEqual(getListingWarnings({ photo_count: 3, has_map_pin: false, duplicate_phone_count: 2 }), ['photos', 'pin', 'duplicate'])
})

test('ledger kinds match the database check and have portal text in both languages', async () => {
  const { LEDGER_KIND_LABELS, LEDGER_STATE_META } = await import('../src/lib/fieldAgents.js')
  const { AGENT_PORTAL_COPY } = await import('../src/components/agent-portal/agentPortalCopy.js')
  const kinds = /kind text not null check \(kind in \(([^)]+)\)\)/.exec(listingsMigration)
  const fromSql = quoted(kinds[1]).sort()
  assert.deepEqual(fromSql, Object.keys(LEDGER_KIND_LABELS).sort())
  for (const language of ['bn', 'en']) {
    assert.deepEqual(Object.keys(AGENT_PORTAL_COPY[language].wallet.kinds).sort(), fromSql, language)
    assert.deepEqual(Object.keys(AGENT_PORTAL_COPY[language].wallet.states).sort(), Object.keys(LEDGER_STATE_META).sort(), language)
  }
})

test('phase 2 tables have RLS with admin-read policies only, and the rollback drops everything', () => {
  const tables = [...listingsMigration.matchAll(/create table if not exists public\.([a-z_]+)/g)].map((match) => match[1])
  assert.deepEqual(tables.sort(), ['field_agent_ledger', 'field_agent_settings'])
  for (const table of tables) {
    assert.match(listingsMigration, new RegExp(`alter table public\\.${table} enable row level security`), table)
    assert.match(listingsRollback, new RegExp(`drop table if exists public\\.${table};`), table)
  }
  const policies = [...listingsMigration.matchAll(/create policy ([a-z_]+) on public\.[a-z_]+\s+for (\w+)/g)]
  assert.equal(policies.length, 2)
  for (const [, name, command] of policies) {
    assert.match(name, /_admin_read$/)
    assert.equal(command, 'select')
  }
  const functions = [...listingsMigration.matchAll(/create or replace function public\.([a-z_]+)\(/g)].map((match) => match[1])
  for (const name of functions) assert.match(listingsRollback, new RegExp(`drop function if exists public\\.${name}\\(`), name)
  const triggers = [...listingsMigration.matchAll(/create trigger ([a-z_]+)/g)].map((match) => match[1])
  assert.equal(triggers.length, 3)
  for (const name of triggers) assert.match(listingsRollback, new RegExp(`drop trigger if exists ${name} on`), name)
  assert.match(listingsRollback, /alter table public\.properties drop column if exists field_agent_id;/)
})

test('a commission or refund problem can never block a customer', () => {
  // Both trigger bodies swallow their own errors.
  assert.equal(listingsMigration.match(/exception when others then/g)?.length, 2)
  // One earning per unlock, even if the trigger fires twice.
  assert.match(listingsMigration, /contact_view_id uuid unique/)
  assert.match(listingsMigration, /on conflict \(contact_view_id\) do nothing/)
  // The agent cannot earn from unlocking their own listing, and free unlocks earn nothing.
  assert.match(listingsMigration, /v_agent\.user_id = new\.user_id/)
  assert.match(listingsMigration, /coalesce\(new\.credits_spent, 0\) <= 0/)
})

// ---------------------------------------------------------------------------
// Phase 3: leads
// ---------------------------------------------------------------------------
const leadsMigration = read('../supabase/migrations/20261212090000_field_agent_leads.sql')
const leadsRollback = read('../scripts/deploy/supabase-selfhost/rollback-field-agent-leads.sql')

test('lead statuses and admin actions match the database', async () => {
  const { LEAD_STATUS_META, LEAD_ADMIN_ACTIONS, getLeadAdminActions } = await import('../src/lib/fieldAgents.js')
  const { AGENT_PORTAL_COPY } = await import('../src/components/agent-portal/agentPortalCopy.js')
  const statuses = /status text not null default 'open' check \(status in \(([^)]+)\)\)/.exec(leadsMigration)
  assert.deepEqual(quoted(statuses[1]).sort(), Object.keys(LEAD_STATUS_META).sort())
  assert.deepEqual(Object.keys(LEAD_ADMIN_ACTIONS).sort(), Object.keys(LEAD_STATUS_META).sort())

  const actions = /if p_action not in \(([^)]+)\) then/.exec(leadsMigration)
  const used = new Set(Object.values(LEAD_ADMIN_ACTIONS).flat())
  assert.deepEqual([...used].sort(), quoted(actions[1]).sort())
  assert.deepEqual(getLeadAdminActions('completed'), [])
  assert.deepEqual(getLeadAdminActions('nonsense'), [])

  // The statuses an agent can hold have portal text in both languages.
  for (const language of ['bn', 'en']) {
    assert.deepEqual(Object.keys(AGENT_PORTAL_COPY[language].leads.status).sort(), ['claimed', 'options_sent'], language)
  }
})

test('lead helpers: budget, countdown and place guessing', async () => {
  const { formatBudget, minutesLeft, guessPlace } = await import('../src/lib/fieldAgents.js')
  assert.equal(formatBudget(8000, 12000), '৳8,000 – ৳12,000')
  assert.equal(formatBudget(null, 12000), 'up to ৳12,000')
  assert.equal(formatBudget(8000, null), 'from ৳8,000')
  assert.equal(formatBudget(9000, 9000), '৳9,000')
  assert.equal(formatBudget(null, null), null)

  const now = Date.parse('2026-12-12T10:00:00Z')
  assert.equal(minutesLeft('2026-12-12T10:30:00Z', now), 30)
  assert.equal(minutesLeft('2026-12-12T10:00:30Z', now), 1)
  assert.equal(minutesLeft('2026-12-12T09:00:00Z', now), 0)
  assert.equal(minutesLeft(null, now), null)

  const divisions = [
    { id: 'dhaka', districts: [
      { name: 'Dhaka', upazillas: [{ name: 'Mirpur' }, { name: 'Savar' }] },
      { name: 'Gazipur', upazillas: [{ name: 'Tongi' }] },
    ] },
  ]
  assert.deepEqual(guessPlace('mirpur 10, dhaka', divisions), { division: 'dhaka', district: 'Dhaka', upazila: 'Mirpur' })
  assert.deepEqual(guessPlace('Anywhere in Gazipur', divisions), { division: 'dhaka', district: 'Gazipur', upazila: '' })
  assert.equal(guessPlace('মিরপুর', divisions), null)
  assert.equal(guessPlace('', divisions), null)
})

test('the leads table has RLS behind orders.manage and the rollback drops everything', () => {
  assert.match(leadsMigration, /alter table public\.field_agent_leads enable row level security/)
  const policies = [...leadsMigration.matchAll(/create policy ([a-z_]+) on public\.[a-z_]+\s+for (\w+)/g)]
  assert.equal(policies.length, 1)
  assert.match(leadsMigration, /field_agent_leads_admin_read[\s\S]{0,160}admin_has_permission\('orders\.manage'\)/)
  assert.match(leadsRollback, /drop table if exists public\.field_agent_leads;/)

  const functions = [...leadsMigration.matchAll(/create or replace function public\.([a-z_]+)\(/g)].map((match) => match[1])
  for (const name of functions) assert.match(leadsRollback, new RegExp(`drop function if exists public\\.${name}\\(`), name)
  const triggers = [...leadsMigration.matchAll(/create trigger ([a-z_]+)/g)].map((match) => match[1])
  assert.equal(triggers.length, 3)
  for (const name of triggers) assert.match(leadsRollback, new RegExp(`drop trigger if exists ${name} on`), name)
})

test('customer contact stays hidden until a lead is claimed, and order triggers cannot block an order', () => {
  // The pool is built without contact details; only held leads include them.
  assert.match(leadsMigration, /field_agent_lead_row\(l, false\)/)
  assert.match(leadsMigration, /'customer_phone', case when p_with_contact then o\.customer_phone else null end/)
  // Two order triggers, the SMS fan-out and the assignment text swallow their own errors.
  assert.equal(leadsMigration.match(/exception when others then/g)?.length, 4)
  // One house-finding earning per lead.
  assert.match(leadsMigration, /create unique index if not exists uq_field_agent_ledger_lead/)
  // A wrong code is returned, not raised, so the attempt counter survives.
  assert.match(leadsMigration, /'completed', false, 'attempts_left'/)
})

// ---------------------------------------------------------------------------
// Phase 4: payouts and referral earnings
// ---------------------------------------------------------------------------
const payoutsMigration = read('../supabase/migrations/20261213090000_field_agent_payouts.sql')
const payoutsRollback = read('../scripts/deploy/supabase-selfhost/rollback-field-agent-payouts.sql')

test('payout helpers: TrxID, payout week and the reserved ledger state', async () => {
  const { normalizeTrxId, payoutWeekThursday, getLedgerEntryState, PAYOUT_STATUS_META } = await import('../src/lib/fieldAgents.js')
  assert.equal(normalizeTrxId(' ab12 cd34 '), 'AB12CD34')
  assert.equal(normalizeTrxId('abc'), null)
  assert.equal(normalizeTrxId('ABC-12345'), null)
  assert.equal(normalizeTrxId(''), null)

  // 2026-12-10 is a Thursday. A payout week runs Thursday to Wednesday, Dhaka time.
  assert.equal(payoutWeekThursday(Date.parse('2026-12-10T06:00:00Z')), '2026-12-10')
  assert.equal(payoutWeekThursday(Date.parse('2026-12-12T06:00:00Z')), '2026-12-10')
  assert.equal(payoutWeekThursday(Date.parse('2026-12-16T06:00:00Z')), '2026-12-10')
  assert.equal(payoutWeekThursday(Date.parse('2026-12-17T06:00:00Z')), '2026-12-17')
  // 19:00 UTC on Wednesday is already Thursday 01:00 in Dhaka.
  assert.equal(payoutWeekThursday(Date.parse('2026-12-16T19:00:00Z')), '2026-12-17')

  const now = Date.parse('2026-12-13T12:00:00Z')
  assert.equal(getLedgerEntryState({ available_at: '2026-12-13T06:00:00Z', payout_id: 'p1' }, now), 'requested')
  assert.equal(getLedgerEntryState({ available_at: '2026-12-13T06:00:00Z', payout_id: 'p1', paid_at: '2026-12-13T08:00:00Z' }, now), 'paid')

  const statuses = /status text not null default 'requested' check \(status in \(([^)]+)\)\)/.exec(payoutsMigration)
  assert.deepEqual(quoted(statuses[1]).sort(), Object.keys(PAYOUT_STATUS_META).sort())
})

test('payout statuses have portal text, and both payout sources have an admin label', async () => {
  const { PAYOUT_STATUS_META, PAYOUT_SOURCE_LABELS, FIELD_AGENT_STATUS_META } = await import('../src/lib/fieldAgents.js')
  const { AGENT_PORTAL_COPY } = await import('../src/components/agent-portal/agentPortalCopy.js')
  const sources = /source text not null check \(source in \(([^)]+)\)\)/.exec(payoutsMigration)
  assert.deepEqual(quoted(sources[1]).sort(), Object.keys(PAYOUT_SOURCE_LABELS).sort())
  for (const language of ['bn', 'en']) {
    assert.deepEqual(Object.keys(AGENT_PORTAL_COPY[language].wallet.payoutStatus).sort(), Object.keys(PAYOUT_STATUS_META).sort(), language)
    assert.deepEqual(Object.keys(AGENT_PORTAL_COPY[language].referrals.status).sort(), Object.keys(FIELD_AGENT_STATUS_META).sort(), language)
  }
})

test('a payout is never paid without a TrxID, and one TrxID pays one payout', () => {
  assert.match(payoutsMigration, /check \(status <> 'paid' or \(trx_id is not null and paid_at is not null\)\)/)
  assert.match(payoutsMigration, /create unique index if not exists uq_field_agent_payouts_trx on public\.field_agent_payouts \(upper\(trx_id\)\)/)
  // One open payout per agent.
  assert.match(payoutsMigration, /uq_field_agent_payouts_open on public\.field_agent_payouts \(agent_id\) where status = 'requested'/)
  // Paying needs the payouts permission; a frozen balance blocks it.
  assert.match(payoutsMigration, /admin_review_field_agent_payout[\s\S]{0,400}assert_admin_permission\('agents\.payouts'\)/)
  assert.match(payoutsMigration, /v_agent\.balance_frozen or v_agent\.status = 'banned'/)
})

test('referral earnings: once per source, one live bonus per invited agent, and never able to undo an earning', () => {
  assert.match(payoutsMigration, /uq_field_agent_ledger_referral\s+on public\.field_agent_ledger \(source_entry_id, kind\)/)
  assert.match(payoutsMigration, /uq_field_agent_ledger_referral_bonus\s+on public\.field_agent_ledger \(source_agent_id\) where kind = 'referral_bonus' and voided_at is null/)
  // Only real work earns referrals, so a referral row can never trigger another.
  assert.match(payoutsMigration, /if new\.kind not in \('unlock', 'house_finding', 'ad'\)/)
  // Taking an earning back takes its referral rows back too.
  assert.match(payoutsMigration, /where source_entry_id = p_entry_id and voided_at is null and amount_bdt > 0/)
  // Referral trigger, approval trigger, payout text and the audit row all swallow their own errors.
  assert.equal(payoutsMigration.match(/exception when others then/g)?.length, 4)
})

test('an Earn Money balance is moved once and cannot be withdrawn twice', () => {
  assert.match(payoutsMigration, /uq_field_agent_ledger_opening\s+on public\.field_agent_ledger \(agent_id\) where kind = 'opening'/)
  // Same balance formula as the old create_withdrawal_request().
  assert.match(payoutsMigration, /status <> 'reversed'[\s\S]{0,200}status in \('requested', 'approved', 'paid'\)/)
  assert.match(payoutsMigration, /update public\.referral_earnings\s+set status = 'reversed'/)
  // The old tables themselves are never dropped or emptied.
  assert.doesNotMatch(payoutsMigration, /drop table[^;]*(referral_earnings|withdrawal_requests|user_wallets)/)
  assert.doesNotMatch(payoutsMigration, /delete from public\.(referral_earnings|withdrawal_requests|user_wallets)/)
})

test('the payouts rollback drops what the migration created', () => {
  assert.match(payoutsMigration, /alter table public\.field_agent_payouts enable row level security/)
  assert.match(payoutsRollback, /drop table if exists public\.field_agent_payouts;/)
  const functions = [...payoutsMigration.matchAll(/create or replace function public\.([a-z_]+)\(/g)].map((match) => match[1])
  for (const name of functions) assert.match(payoutsRollback, new RegExp(`drop function if exists public\\.${name}\\(`), name)
  const triggers = [...payoutsMigration.matchAll(/create trigger ([a-z_]+)/g)].map((match) => match[1])
  assert.equal(triggers.length, 3)
  for (const name of triggers) assert.match(payoutsRollback, new RegExp(`drop trigger if exists ${name} on`), name)
  for (const column of ['payout_id', 'source_entry_id', 'source_agent_id']) assert.match(payoutsRollback, new RegExp(`drop column if exists ${column}`), column)
})

// ---------------------------------------------------------------------------
// Phase 5: automatic trust score and ad links
// ---------------------------------------------------------------------------
const trustMigration = read('../supabase/migrations/20261214090000_field_agent_trust_ads.sql')
const trustRollback = read('../scripts/deploy/supabase-selfhost/rollback-field-agent-trust-ads.sql')

test('trust reasons used by the database all have admin wording', async () => {
  const { TRUST_REASON_LABELS, describeTrustChange } = await import('../src/lib/fieldAgents.js')
  const reasons = new Set([...trustMigration.matchAll(/field_agent_adjust_trust\([^;]*?, '([a-z_]+)',/g)].map((match) => match[1]))
  assert.deepEqual([...reasons].sort(), Object.keys(TRUST_REASON_LABELS).sort())
  assert.equal(describeTrustChange({ reason: 'listing_approved', data: { change: 1, score: 96 } }), 'Trust +1, now 96: Listing approved')
  assert.equal(describeTrustChange({ reason: 'strike', data: { change: -15, score: 45 } }), 'Trust -15, now 45: Strike')
  assert.equal(describeTrustChange({ reason: null, data: {} }), 'Trust')
})

test('the trust rules: suspension below 50, a later payable time from 50 to 79, and approval points once per listing', () => {
  assert.match(trustMigration, /new\.trust_score < 50 and new\.trust_score < old\.trust_score and new\.status = 'approved'/)
  assert.match(trustMigration, /if v_score between 50 and 79 then/)
  assert.match(trustMigration, /e\.reason = 'listing_approved'\s+and e\.data ->> 'property_id' = new\.id::text/)
  // The score is clamped to 0..100 in one place.
  assert.match(trustMigration, /v_after := least\(100, greatest\(0, v_before \+ p_points\)\);/)
  // Listing, strike, lead and refund scoring, the ad payment and the two inherited SMS handlers swallow their own errors.
  assert.equal(trustMigration.match(/exception when others then/g)?.length, 6)
})

test('an ad link belongs to one live listing of the agent, texts nobody on creation, and pays once', () => {
  assert.match(trustMigration, /uq_payment_links_active_ad\s+on public\.payment_links \(ad_property_id\) where ad_property_id is not null and status = 'ACTIVE'/)
  assert.match(trustMigration, /uq_field_agent_ledger_ad\s+on public\.field_agent_ledger \(payment_link_id\)/)
  assert.match(trustMigration, /v_property\.field_agent_id is distinct from v_agent\.id/)
  // The insert names no customer_phone, so the house-search payment text is never sent for an ad.
  const insert = /insert into public\.payment_links \(([^)]+)\)/.exec(trustMigration)
  assert.ok(insert && !insert[1].includes('customer_phone'))
  // And the payer of an ad gets the ad text, not the house-search one.
  assert.match(trustMigration, /when coalesce\(v_is_ad, false\) then 'agent_ad_paid'/)
})

test('the settings dialog offers exactly the settings the database accepts', () => {
  const allowed = /v_allowed constant text\[\] := array\[([^\]]+)\]/.exec(trustMigration)
  const dialog = read('../src/components/admin-panel/field-agents/FieldAgentSettingsDialog.jsx')
  for (const key of quoted(allowed[1])) assert.ok(dialog.includes(key), key)
  // Every allowed key is a real column added by one of the migrations.
  const allSql = ['20261211090000_field_agent_listings', '20261212090000_field_agent_leads', '20261213090000_field_agent_payouts', '20261214090000_field_agent_trust_ads']
    .map((name) => read(`../supabase/migrations/${name}.sql`))
    .join('\n')
  for (const key of quoted(allowed[1])) assert.match(allSql, new RegExp(`\\b${key} (?:numeric|int)`), key)
})

test('the trust and ads rollback drops what the migration created', () => {
  const functions = [...trustMigration.matchAll(/create or replace function public\.([a-z_]+)\(/g)].map((match) => match[1])
  // queue_sms_for_payment is restored by re-applying its own migration, not dropped.
  for (const name of functions.filter((name) => name !== 'queue_sms_for_payment')) {
    assert.match(trustRollback, new RegExp(`drop function if exists public\\.${name}\\(`), name)
  }
  assert.match(trustRollback, /re-apply supabase\/migrations\/20261130120000_sms_payment_link\.sql/)
  const triggers = [...trustMigration.matchAll(/create trigger ([a-z_]+)/g)].map((match) => match[1])
  assert.equal(triggers.length, 7)
  for (const name of triggers) assert.match(trustRollback, new RegExp(`drop trigger if exists ${name} on`), name)
  for (const column of ['field_agent_id', 'ad_property_id', 'ad_days', 'payment_link_id', 'trust_strike', 'ad_price_bdt']) {
    assert.match(trustRollback, new RegExp(`drop column if exists ${column}`), column)
  }
})

test('after login an agent lands on the portal, everyone else on the dashboard', async () => {
  const { buildPostAuthHref, isAgentPortalHost } = await import('../src/lib/routePaths.js')
  assert.equal(isAgentPortalHost('agents.newtolet.com'), true)
  assert.equal(isAgentPortalHost('www.newtolet.com'), false)
  assert.equal(isAgentPortalHost('admin.newtolet.com'), false)
  assert.equal(isAgentPortalHost(''), false)

  assert.equal(buildPostAuthHref({ hostname: 'agents.newtolet.com' }), '/agent')
  assert.equal(buildPostAuthHref({ hostname: 'www.newtolet.com' }), '/dashboard?tab=dashboard')
  // Registering from the portal's intro on the main site still returns to the portal.
  assert.equal(buildPostAuthHref({ hostname: 'www.newtolet.com', next: '/agent/' }), '/agent')
  assert.equal(buildPostAuthHref({ hostname: 'www.newtolet.com', next: '/agents-of-chaos' }), '/dashboard?tab=dashboard')
  assert.equal(buildPostAuthHref({ hostname: 'www.newtolet.com', next: 'https://evil.example/agent/' }), '/dashboard?tab=dashboard')

  const nginx = read('../scripts/deploy/nginx-newtolet-agents.conf')
  assert.match(nginx, /location ~ \^\/dashboard\/\?\$ \{\s+return 302 \/agent\/;/)
})

// ---------------------------------------------------------------------------
// Admin panel critique fixes (F1, F6, F7, F8, F28)
// ---------------------------------------------------------------------------

test('red is kept for strikes, suspension and bans: a rejection is neutral', async () => {
  const { FIELD_AGENT_STATUS_META, AGENT_LISTING_STATUS_META, PAYOUT_STATUS_META } = await import('../src/lib/fieldAgents.js')
  assert.equal(FIELD_AGENT_STATUS_META.rejected.variant, 'neutral')
  assert.equal(AGENT_LISTING_STATUS_META.rejected.variant, 'neutral')
  assert.equal(PAYOUT_STATUS_META.rejected.variant, 'neutral')
  assert.equal(FIELD_AGENT_STATUS_META.suspended.variant, 'danger')
  assert.equal(FIELD_AGENT_STATUS_META.banned.variant, 'danger')
})

test('an item is overdue after 24 hours of waiting', async () => {
  const { isWaitingOverdue } = await import('../src/lib/fieldAgents.js')
  const now = Date.parse('2026-12-07T12:00:00Z')
  assert.equal(isWaitingOverdue('2026-12-06T11:59:00Z', now), true)
  assert.equal(isWaitingOverdue('2026-12-06T12:01:00Z', now), false)
  assert.equal(isWaitingOverdue(null, now), false)
  assert.equal(isWaitingOverdue('not a date', now), false)
})

test('the options deadline is ok, soon (an hour or less) or missed, never "0 min"', async () => {
  const { leadDeadlineState, formatMinutes } = await import('../src/lib/fieldAgents.js')
  const now = Date.parse('2026-12-07T12:00:00Z')
  assert.deepEqual(leadDeadlineState('2026-12-07T15:00:00Z', now), { state: 'ok', minutes: 180 })
  assert.deepEqual(leadDeadlineState('2026-12-07T13:00:00Z', now), { state: 'soon', minutes: 60 })
  assert.deepEqual(leadDeadlineState('2026-12-07T12:00:30Z', now), { state: 'soon', minutes: 1 })
  assert.deepEqual(leadDeadlineState('2026-12-07T11:00:00Z', now), { state: 'missed', minutes: 0 })
  assert.deepEqual(leadDeadlineState(null, now), { state: 'none', minutes: null })
  assert.equal(formatMinutes(45), '45 min')
  assert.equal(formatMinutes(120), '2 h')
  assert.equal(formatMinutes(200), '3 h 20 min')
})

test('a queue that could not be counted is null, never 0', () => {
  const service = read('../src/services/admin/dashboard.js')
  // buildQueueCounts is pure; extract and run it without the Supabase client.
  const source = /export const buildQueueCounts = (\(parts, now = new Date\(\)\) => \{[\s\S]*?\n\})\n/.exec(service)
  assert.ok(source, 'buildQueueCounts not found')
  const buildQueueCounts = new Function(`return ${source[1]}`)()
  const counts = buildQueueCounts({
    properties: { value: 4, error: null },
    payments: { value: null, error: { code: 'UNAVAILABLE' } },
    refunds: { value: 0, error: null },
    inquiries: { value: 2, error: null },
    feedback: { value: 1, error: null },
    customerOrders: { value: null, error: { code: 'UNAVAILABLE' } },
    agentApplications: { value: 3, error: null },
    agentListings: { value: null, error: { code: 'MISSING_TABLE' } },
    agentLeads: { value: 0, error: null },
    agentPayouts: undefined,
  })
  assert.equal(counts.pendingProperties, 4)
  assert.equal(counts.awaitingPayments, null)
  assert.equal(counts.customerOrdersAttention, null)
  assert.equal(counts.requestedRefunds, 0)
  assert.equal(counts.agentApplications, 3)
  assert.equal(counts.agentListings, null)
  assert.equal(counts.agentPayouts, null)
  assert.equal(counts.total, 10)
  // The dashboard's waiting counts follow the same rule.
  assert.match(service, /const waiting = \(group, name\) => metrics\[group\]\?\.\[name\]\?\.value \?\? null/)
  assert.match(service, /pendingProperties: waiting\('properties', 'pending'\)/)
})

test('every sidebar badge reads a count the service provides, and staff never see a migration path', async () => {
  const config = read('../src/components/admin-panel/adminPanelConfig.js')
  const service = read('../src/services/admin/dashboard.js')
  const badgeKeys = [...config.matchAll(/badgeKey: '([A-Za-z]+)'/g)].map((match) => match[1])
  assert.ok(badgeKeys.includes('agentApplications') && badgeKeys.includes('agentPayouts'))
  for (const key of badgeKeys) assert.match(service, new RegExp(`\\b${key}:`), key)

  const { readdirSync } = await import('node:fs')
  const roots = ['../src/components/admin-panel/sections/', '../src/components/admin-panel/field-agents/', '../src/Component/Admin/']
  for (const root of roots) {
    for (const name of readdirSync(new URL(root, import.meta.url))) {
      if (!name.endsWith('.jsx')) continue
      const source = read(root + name)
      // A migration file may only be named as the `migration` prop of NotSetUpNotice,
      // which shows it to the owner alone.
      const stray = [...source.matchAll(/supabase\/migrations\/[^\s"'<]+/g)].filter((match) => !/migration="$/.test(source.slice(0, match.index)))
      assert.deepEqual(stray.map((match) => match[0]), [], name)
    }
  }
})
