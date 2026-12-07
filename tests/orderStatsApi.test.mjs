// Order Stats API (LifeOS dashboard): the pure modules of the Edge Function
// (routing, query parsing, response shaping, OpenAPI) plus static checks that
// index.ts is read-only and calls SQL functions that exist, with parameter
// names that exist.

import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { ApiError } from '../supabase/functions/_shared/apiErrors.ts'
import {
  COUNT_KEYS,
  ORDER_FIELDS,
  SERIES,
  matchRoute,
  parseRecentQuery,
  parseSeriesQuery,
  parseSummaryQuery,
  serializeOrder,
} from '../supabase/functions/order-stats/validation.ts'
import { openApiSpec } from '../supabase/functions/order-stats/openapi.ts'

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8')
const migration = read('../supabase/migrations/20261208090000_order_stats_api.sql')
const rollback = read('../scripts/deploy/supabase-selfhost/rollback-order-stats-api.sql')
const indexSource = read('../supabase/functions/order-stats/index.ts')

const AGENT_FUNCTIONS = ['agent_order_recent', 'agent_order_stats_series', 'agent_order_stats_summary']
const HELPER_FUNCTIONS = ['os_order_facts', 'os_zero']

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

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------

test('routes resolve behind both URLs', () => {
  assert.deepEqual(matchRoute('GET', '/functions/v1/order-stats/summary'), { name: 'summary' })
  for (const name of ['hourly', 'daily', 'weekly', 'monthly', 'recent']) {
    assert.deepEqual(matchRoute('GET', `/order-stats/${name}`), { name })
  }
  assert.deepEqual(matchRoute('GET', '/order-stats/openapi.json'), { name: 'openapi' })
})

test('unknown routes are 404 and every method but GET is refused', () => {
  throwsApi(() => matchRoute('GET', '/order-stats/'), 404, 'NOT_FOUND')
  throwsApi(() => matchRoute('GET', '/order-stats/yearly'), 404, 'NOT_FOUND')
  throwsApi(() => matchRoute('GET', '/order-stats/orders/NT-2026-0001'), 404, 'NOT_FOUND')
  throwsApi(() => matchRoute('GET', '/order-stats/constructor'), 404, 'NOT_FOUND')
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
    for (const route of ['summary', 'hourly', 'daily', 'weekly', 'monthly', 'recent']) {
      throwsApi(() => matchRoute(method, `/order-stats/${route}`), 405, 'METHOD_NOT_ALLOWED')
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
  throwsApi(() => parseSummaryQuery(query('status=paid')), 400, 'VALIDATION_ERROR')
})

test('each report has its own unit, default and limit', () => {
  assert.deepEqual(parseSeriesQuery('hourly', query('')), { unit: 'hour', count: 48, until: null, tz: 'Asia/Dhaka' })
  assert.deepEqual(parseSeriesQuery('daily', query('')), { unit: 'day', count: 30, until: null, tz: 'Asia/Dhaka' })
  assert.deepEqual(parseSeriesQuery('weekly', query('')), { unit: 'week', count: 12, until: null, tz: 'Asia/Dhaka' })
  assert.deepEqual(parseSeriesQuery('monthly', query('')), { unit: 'month', count: 12, until: null, tz: 'Asia/Dhaka' })
  assert.deepEqual(parseSeriesQuery('hourly', query('hours=24&until=2026-12-01&tz=UTC')), { unit: 'hour', count: 24, until: '2026-12-01', tz: 'UTC' })
  assert.equal(parseSeriesQuery('hourly', query('hours=336')).count, 336)
  assert.equal(parseSeriesQuery('daily', query('days=366')).count, 366)
  assert.equal(parseSeriesQuery('weekly', query('weeks=104')).count, 104)
  assert.equal(parseSeriesQuery('monthly', query('months=60')).count, 60)
})

test('reports refuse bad counts, dates and foreign parameters', () => {
  const bad = (name, text) => throwsApi(() => parseSeriesQuery(name, query(text)), 400, 'VALIDATION_ERROR').message
  assert.match(bad('hourly', 'hours=337'), /hours must be a whole number between 1 and 336/)
  assert.match(bad('daily', 'days=0'), /days must be a whole number/)
  assert.match(bad('weekly', 'weeks=105'), /weeks must be a whole number/)
  assert.match(bad('monthly', 'months=61'), /months must be a whole number/)
  assert.match(bad('monthly', 'months=1.5'), /months must be a whole number/)
  assert.match(bad('monthly', 'days=30'), /days is not a known parameter/)
  assert.match(bad('daily', 'until=2026-02-31'), /until must be a date/)
  assert.match(bad('daily', 'until=yesterday'), /until must be a date/)
  assert.match(bad('daily', 'tz=Nowhere/City'), /tz is not a known time zone/)
})

test('the limits are the ones the SQL enforces', () => {
  for (const spec of Object.values(SERIES)) {
    assert.match(migration, new RegExp(`when '${spec.unit}' then v_max := ${spec.max};`), spec.unit)
  }
})

test('recent takes a limit', () => {
  assert.deepEqual(parseRecentQuery(query('')), { limit: 20 })
  assert.deepEqual(parseRecentQuery(query('limit=100')), { limit: 100 })
  throwsApi(() => parseRecentQuery(query('limit=101')), 400, 'VALIDATION_ERROR')
  throwsApi(() => parseRecentQuery(query('phone=01712345678')), 400, 'VALIDATION_ERROR')
})

// ---------------------------------------------------------------------------
// Response
// ---------------------------------------------------------------------------

test('an order carries no customer detail, whatever the database sends', () => {
  const order = serializeOrder({
    id: 'o-1', order_no: 'NT-2026-0042', status: 'pending', paid: true, paid_verified: true, refunded: false, cost_bdt: 500,
    paid_amount_bdt: 500, source: 'messenger', category: 'Family', division: 'Dhaka', district: 'Dhaka', area: 'Mirpur',
    rooms: 2, max_budget_bdt: 15000, created_at: '2026-12-06T10:00:00Z', paid_at: '2026-12-06T10:05:00Z',
    customer_name: 'Rahim', customer_phone: '01712345678', facebook_thread_url: 'https://m.me/x', user_id: 'u-1',
    additional_preferences: '{"notes":"call me"}', admin_note: 'vip',
  })
  assert.deepEqual(Object.keys(order), ORDER_FIELDS)
  const text = JSON.stringify(order)
  for (const secret of ['Rahim', '01712345678', 'm.me', 'user_id', 'call me', 'vip']) {
    assert.ok(!text.includes(secret), `${secret} must not leave the server`)
  }
  assert.equal(serializeOrder({}).order_no, null)
})

test('neither the field list nor the SQL behind it names a private column', () => {
  const privateColumns = ['customer_name', 'customer_phone', 'facebook_name', 'facebook_thread_url', 'user_id', 'additional_preferences', 'admin_note', 'sub_area', 'job_feed', 'idempotency_key', 'created_by_label']
  for (const field of privateColumns) assert.ok(!ORDER_FIELDS.includes(field), field)
  const sql = migration.replace(/--.*$/gm, '')
  for (const column of privateColumns) assert.ok(!sql.includes(column), `the migration must not read ${column}`)
  const recent = sql.slice(sql.indexOf('create or replace function public.agent_order_recent('), sql.indexOf('revoke all on function'))
  for (const field of ORDER_FIELDS) assert.match(recent, new RegExp(`\\b(as ${field}|[of]\\.${field})\\b`), field)
})

test('the OpenAPI spec covers every route, GET only', () => {
  const spec = openApiSpec()
  assert.deepEqual(Object.keys(spec.paths), ['/summary', '/hourly', '/daily', '/weekly', '/monthly', '/recent'])
  for (const path of Object.values(spec.paths)) assert.deepEqual(Object.keys(path), ['get'])
  assert.deepEqual(Object.keys(spec.components.schemas.Counts.properties), COUNT_KEYS)
  assert.equal(spec.paths['/weekly'].get.parameters[0].name, 'weeks')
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

test('the count keys are the ones the SQL produces', () => {
  const zero = JSON.parse(/select '(\{[^']+\})'::jsonb;/.exec(migration)[1])
  assert.deepEqual(Object.keys(zero), COUNT_KEYS)
  const series = migration.slice(migration.indexOf('create or replace function public.agent_order_stats_series('), migration.indexOf('create or replace function public.agent_order_stats_summary('))
  for (const key of COUNT_KEYS) assert.ok(series.includes(`'${key}',`), `the series does not fill ${key}`)
})

test('index.ts is read-only: no table access, no writes, GET only', () => {
  const code = indexSource.replace(/\/\/.*$/gm, '')
  assert.ok(!/\.from\(/.test(code), 'all reads go through agent_* functions')
  assert.ok(!/\.(insert|update|upsert|delete)\(/.test(code), 'the API never writes')
  assert.ok(!/request\.(json|text|formData)\(/.test(code), 'the API never reads a request body')
  assert.match(code, /"Access-Control-Allow-Methods": "GET, OPTIONS"/)
  const called = [...code.matchAll(/rpc\(supabase,\s*"([a-z_]+)"/g)].map((m) => m[1])
  assert.deepEqual([...new Set(called)].sort(), [...AGENT_FUNCTIONS, 'co_rate_limit_hit'].sort())
})

test('the SQL only reads', () => {
  const sql = migration.replace(/--.*$/gm, '')
  assert.ok(!/\b(insert\s+into|update\s+public|delete\s+from|truncate|alter\s+table|create\s+table|create\s+index|create\s+policy|drop\s+)/i.test(sql))
  for (const fn of [...AGENT_FUNCTIONS, 'os_order_facts']) {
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
