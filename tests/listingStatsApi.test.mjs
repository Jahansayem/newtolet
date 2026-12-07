// Listing Stats API (LifeOS dashboard): the pure modules of the Edge Function
// (routing, query parsing, response shaping, OpenAPI) plus static checks that
// index.ts is read-only and calls SQL functions that exist, with parameter
// names that exist.

import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { ApiError } from '../supabase/functions/_shared/apiErrors.ts'
import {
  COUNT_KEYS,
  LISTING_FIELDS,
  matchRoute,
  parseDailyQuery,
  parseHourlyQuery,
  parseRecentQuery,
  parseSummaryQuery,
  serializeListing,
} from '../supabase/functions/listing-stats/validation.ts'
import { openApiSpec } from '../supabase/functions/listing-stats/openapi.ts'
import { listingUrl } from '../supabase/functions/_shared/listingSeo.js'

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8')
const migration = read('../supabase/migrations/20261207090000_listing_stats_api.sql')
const rollback = read('../scripts/deploy/supabase-selfhost/rollback-listing-stats-api.sql')
const indexSource = read('../supabase/functions/listing-stats/index.ts')

const AGENT_FUNCTIONS = ['agent_listing_recent', 'agent_listing_stats_daily', 'agent_listing_stats_hourly', 'agent_listing_stats_summary']
const HELPER_FUNCTIONS = ['ls_check_tz', 'ls_listing_counts', 'ls_listing_events', 'ls_listing_zero']

const throwsApi = (fn, status, code) => {
  let error = null
  try {
    fn()
  } catch (caught) {
    error = caught
  }
  assert.ok(error instanceof ApiError, 'expected an ApiError')
  assert.equal(error.status, status)
  assert.equal(error.code, code)
  return error
}

const query = (text) => new URLSearchParams(text)
// 2026-12-06 20:30 UTC is already 2026-12-07 02:30 in Dhaka.
const NOW = new Date('2026-12-06T20:30:00Z')

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------

test('routes resolve behind both URLs', () => {
  assert.deepEqual(matchRoute('GET', '/functions/v1/listing-stats/summary'), { name: 'summary' })
  assert.deepEqual(matchRoute('GET', '/listing-stats/daily'), { name: 'daily' })
  assert.deepEqual(matchRoute('GET', '/listing-stats/hourly/'), { name: 'hourly' })
  assert.deepEqual(matchRoute('get', '/listing-stats/recent'), { name: 'recent' })
  assert.deepEqual(matchRoute('GET', '/listing-stats/openapi.json'), { name: 'openapi' })
})

test('unknown routes are 404 and every method but GET is refused', () => {
  throwsApi(() => matchRoute('GET', '/listing-stats/'), 404, 'NOT_FOUND')
  throwsApi(() => matchRoute('GET', '/listing-stats/weekly'), 404, 'NOT_FOUND')
  throwsApi(() => matchRoute('GET', '/listing-stats/daily/2026-12-01'), 404, 'NOT_FOUND')
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
    for (const route of ['summary', 'daily', 'hourly', 'recent']) {
      throwsApi(() => matchRoute(method, `/listing-stats/${route}`), 405, 'METHOD_NOT_ALLOWED')
    }
  }
})

// ---------------------------------------------------------------------------
// Query parameters
// ---------------------------------------------------------------------------

test('summary takes a time zone and nothing else', () => {
  assert.deepEqual(parseSummaryQuery(query('')), { tz: 'Asia/Dhaka' })
  assert.deepEqual(parseSummaryQuery(query('tz=UTC')), { tz: 'UTC' })
  throwsApi(() => parseSummaryQuery(query('tz=Mars/Olympus')), 400, 'VALIDATION_ERROR')
  throwsApi(() => parseSummaryQuery(query("tz=UTC';drop")), 400, 'VALIDATION_ERROR')
  throwsApi(() => parseSummaryQuery(query('status=approved')), 400, 'VALIDATION_ERROR')
})

test('daily defaults to the last 30 days of the Dhaka calendar', () => {
  assert.deepEqual(parseDailyQuery(query(''), NOW), { from: '2026-11-08', to: '2026-12-07', tz: 'Asia/Dhaka' })
  assert.deepEqual(parseDailyQuery(query('tz=UTC'), NOW), { from: '2026-11-07', to: '2026-12-06', tz: 'UTC' })
})

test('daily accepts days, or from and to', () => {
  assert.deepEqual(parseDailyQuery(query('days=1'), NOW), { from: '2026-12-07', to: '2026-12-07', tz: 'Asia/Dhaka' })
  assert.deepEqual(parseDailyQuery(query('days=7'), NOW), { from: '2026-12-01', to: '2026-12-07', tz: 'Asia/Dhaka' })
  assert.deepEqual(parseDailyQuery(query('days=3&to=2026-03-01'), NOW), { from: '2026-02-27', to: '2026-03-01', tz: 'Asia/Dhaka' })
  assert.deepEqual(parseDailyQuery(query('from=2026-11-01'), NOW), { from: '2026-11-01', to: '2026-12-07', tz: 'Asia/Dhaka' })
  assert.deepEqual(parseDailyQuery(query('from=2026-01-01&to=2026-12-31'), NOW).to, '2026-12-31')
  assert.equal(parseDailyQuery(query('days=366'), NOW).from, '2025-12-07')
})

test('daily refuses bad ranges', () => {
  const bad = (text) => throwsApi(() => parseDailyQuery(query(text), NOW), 400, 'VALIDATION_ERROR').message
  assert.match(bad('from=2026-12-08'), /to must not be before from/)
  assert.match(bad('from=2025-12-06'), /at most 366 days/)
  assert.match(bad('from=2026-02-31'), /from must be a date/)
  assert.match(bad('to=31-12-2026'), /to must be a date/)
  assert.match(bad('days=0'), /days must be a whole number/)
  assert.match(bad('days=367'), /days must be a whole number/)
  assert.match(bad('days=7&from=2026-12-01'), /days or from, not both/)
  assert.match(bad('limit=5'), /limit is not a known parameter/)
})

test('hourly defaults to 48 buckets ending now', () => {
  assert.deepEqual(parseHourlyQuery(query(''), NOW), { from: '2026-12-04T21:30:00.000Z', to: '2026-12-06T20:30:00.000Z', tz: 'Asia/Dhaka' })
  assert.deepEqual(parseHourlyQuery(query('hours=1'), NOW), { from: '2026-12-06T20:30:00.000Z', to: '2026-12-06T20:30:00.000Z', tz: 'Asia/Dhaka' })
})

test('hourly accepts explicit times with a zone', () => {
  assert.deepEqual(
    parseHourlyQuery(query('from=2026-12-06T00:00:00%2B06:00&to=2026-12-06T23:59:00%2B06:00'), NOW),
    { from: '2026-12-05T18:00:00.000Z', to: '2026-12-06T17:59:00.000Z', tz: 'Asia/Dhaka' },
  )
  // An unencoded plus sign reaches the server as a space.
  assert.equal(parseHourlyQuery(query('from=2026-12-06T00:00:00+06:00'), NOW).from, '2026-12-05T18:00:00.000Z')
  assert.equal(parseHourlyQuery(query('from=2026-12-06T00:00Z'), NOW).from, '2026-12-06T00:00:00.000Z')
})

test('hourly refuses bad ranges', () => {
  const bad = (text) => throwsApi(() => parseHourlyQuery(query(text), NOW), 400, 'VALIDATION_ERROR').message
  assert.match(bad('from=2026-12-06T00:00:00'), /from must be a time with a zone/)
  assert.match(bad('from=2026-12-06'), /from must be a time with a zone/)
  assert.match(bad('from=2026-12-07T00:00:00Z'), /to must not be before from/)
  assert.match(bad('from=2026-11-01T00:00:00Z'), /at most 14 days/)
  assert.match(bad('hours=337'), /hours must be a whole number/)
  assert.match(bad('hours=2&from=2026-12-06T00:00:00Z'), /hours or from, not both/)
})

test('recent takes since and limit', () => {
  assert.deepEqual(parseRecentQuery(query('')), { since: null, limit: 20 })
  assert.deepEqual(parseRecentQuery(query('since=2026-12-06T00:00:00Z&limit=100')), { since: '2026-12-06T00:00:00.000Z', limit: 100 })
  throwsApi(() => parseRecentQuery(query('limit=101')), 400, 'VALIDATION_ERROR')
  throwsApi(() => parseRecentQuery(query('limit=abc')), 400, 'VALIDATION_ERROR')
  throwsApi(() => parseRecentQuery(query('since=yesterday')), 400, 'VALIDATION_ERROR')
  throwsApi(() => parseRecentQuery(query('phone=017')), 400, 'VALIDATION_ERROR')
})

// ---------------------------------------------------------------------------
// Response
// ---------------------------------------------------------------------------

test('a listing carries public fields only, whatever the database sends', () => {
  const id = '0b9c2f8e-1111-4222-8333-444455556666'
  const listing = serializeListing({
    id, number: '104512', category: 'Family', property_type: 'Apartment', district: 'Dhaka', area: 'Mirpur', rent_bdt: 15000,
    rent_negotiable: false, status: 'approved', availability: 'available', is_public: true, is_featured: false,
    created_at: '2026-12-06T10:00:00Z', reviewed_at: '2026-12-06T10:00:00Z', expires_at: '2027-02-04T10:00:00Z',
    contact_number: '01711111111', user_id: 'u-1', moderation_reason: 'x', internal_note: 'y',
  })
  assert.deepEqual(Object.keys(listing), [...LISTING_FIELDS, 'url'])
  assert.equal(listing.url, listingUrl(id))
  const text = JSON.stringify(listing)
  for (const secret of ['01711111111', 'contact_number', 'user_id', 'moderation_reason', 'internal_note']) {
    assert.ok(!text.includes(secret), `${secret} must not leave the server`)
  }
})

test('a listing that is not public has no page link', () => {
  assert.equal(serializeListing({ id: 'x', status: 'pending', is_public: false }).url, null)
  assert.equal(serializeListing({}).url, null)
})

test('the listing field list never names a private column', () => {
  for (const field of ['contact_number', 'contact_phone_key', 'user_id', 'moderation_reason', 'internal_note', 'reviewed_by', 'deleted_by']) {
    assert.ok(!LISTING_FIELDS.includes(field), field)
  }
  const recent = migration.slice(migration.indexOf('create or replace function public.agent_listing_recent('), migration.indexOf('-- 6. Access'))
  for (const column of ['contact_number', 'contact_phone_key', 'user_id', 'moderation_reason', 'internal_note', 'short_description', 'house_plot', 'road']) {
    assert.ok(!recent.includes(column), `agent_listing_recent must not select ${column}`)
  }
  // Every field the API returns is one the SQL function produces.
  for (const field of LISTING_FIELDS) assert.match(recent, new RegExp(`\\b(as ${field}|p\\.${field})\\b`), field)
})

test('the OpenAPI spec covers every route, GET only', () => {
  const spec = openApiSpec()
  assert.deepEqual(Object.keys(spec.paths), ['/summary', '/daily', '/hourly', '/recent'])
  for (const path of Object.values(spec.paths)) assert.deepEqual(Object.keys(path), ['get'])
  assert.deepEqual(Object.keys(spec.components.schemas.Counts.properties), COUNT_KEYS)
  assert.doesNotThrow(() => JSON.stringify(spec))
})

// ---------------------------------------------------------------------------
// index.ts against the migration
// ---------------------------------------------------------------------------

const sqlParams = (fn) => {
  const start = migration.indexOf(`create or replace function public.${fn}(`)
  assert.ok(start !== -1, `SQL function ${fn} is missing from the migration`)
  const open = migration.indexOf('(', start)
  const end = migration.indexOf('returns', open)
  return [...migration.slice(open, end).matchAll(/\b(p_[a-z0-9_]+)\s+([a-z]+)/g)].map((m) => m[1])
}

test('every agent_* rpc call uses a function and parameter names that exist in the migration', () => {
  const calls = [...indexSource.matchAll(/rpc\(supabase,\s*"(agent_[a-z_]+)",\s*\{([^}]*)\}/g)]
  assert.deepEqual([...new Set(calls.map((call) => call[1]))].sort(), AGENT_FUNCTIONS)
  for (const [, fn, body] of calls) {
    const sent = [...body.matchAll(/\b(p_[a-z0-9_]+)\s*:/g)].map((m) => m[1])
    assert.deepEqual(sent.sort(), sqlParams(fn).sort(), `${fn} parameters`)
  }
})

test('the count keys are the kinds the SQL produces', () => {
  const zero = JSON.parse(/select '(\{[^']+\})'::jsonb;/.exec(migration)[1])
  assert.deepEqual(Object.keys(zero), COUNT_KEYS)
  const events = migration.slice(migration.indexOf('cross join lateral (values'), migration.indexOf(') as e(kind, happened_at)'))
  assert.deepEqual([...events.matchAll(/^\s*\('([a-z_]+)',/gm)].map((m) => m[1]), COUNT_KEYS)
})

test('index.ts is read-only: no table access, no writes, GET only', () => {
  const code = indexSource.replace(/\/\/.*$/gm, '')
  assert.ok(!/\.from\(/.test(code), 'all reads go through agent_* functions')
  assert.ok(!/\.(insert|update|upsert|delete)\(/.test(code), 'the API never writes')
  assert.ok(!/request\.(json|text|formData)\(/.test(code), 'the API never reads a request body')
  assert.match(code, /"Access-Control-Allow-Methods": "GET, OPTIONS"/)
  // The only other SQL function it may call is the rate-limit counter.
  const called = [...code.matchAll(/rpc\(supabase,\s*"([a-z_]+)"/g)].map((m) => m[1])
  assert.deepEqual([...new Set(called)].sort(), [...AGENT_FUNCTIONS, 'co_rate_limit_hit'].sort())
})

test('the SQL only reads', () => {
  const sql = migration.replace(/--.*$/gm, '')
  assert.ok(!/\b(insert\s+into|update\s+public|delete\s+from|truncate|alter\s+table|create\s+table|create\s+index|create\s+policy|drop\s+)/i.test(sql))
  for (const fn of [...AGENT_FUNCTIONS, 'ls_listing_events', 'ls_listing_counts', 'ls_check_tz']) {
    const at = sql.indexOf(`create or replace function public.${fn}(`)
    assert.match(sql.slice(at, sql.indexOf('as $$', at)), /\bstable\b/, `${fn} must be stable`)
  }
})

test('every function is service-role only and the rollback drops each one', () => {
  for (const fn of [...AGENT_FUNCTIONS, ...HELPER_FUNCTIONS]) {
    assert.match(migration, new RegExp(`revoke all on function public\\.${fn}\\([^)]*\\) from public, anon, authenticated;`))
    assert.match(migration, new RegExp(`grant execute on function public\\.${fn}\\([^)]*\\) to service_role;`))
    assert.match(rollback, new RegExp(`drop function if exists public\\.${fn}\\(`))
  }
  assert.ok(!/to (anon|authenticated|public)\b/.test(migration.replace(/--.*$/gm, '')), 'nothing is granted to a client role')
})
