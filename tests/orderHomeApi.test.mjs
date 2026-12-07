// Order Home API (Muse AI agents): the pure modules of the Edge Function
// (routing, validation, response shaping, OpenAPI) plus static checks that
// index.ts calls SQL functions that exist, with parameter names that exist, and
// that the option lists match the /orderhome website form.

import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { ApiError } from '../supabase/functions/_shared/apiErrors.ts'
import {
  BATH_ROOMS,
  CATEGORIES,
  DIVISIONS,
  GENDERS,
  PAY_URL_BASE,
  PREFERENCES,
  matchRoute,
  normalizePhone,
  options,
  parseCreateBody,
  parsePhoneQuery,
  serializeOrder,
} from '../supabase/functions/order-home/validation.ts'
import { openApiSpec } from '../supabase/functions/order-home/openapi.ts'
import { categories, divisions } from '../src/utils/bangladeshLocations.js'
import { PAY_LINK_BASE } from '../supabase/functions/_shared/sms.js'

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8')
const migration = read('../supabase/migrations/20261201090000_order_home_agent_api.sql')
const indexSource = read('../supabase/functions/order-home/index.ts')
const formSource = read('../src/Component/Navber/CreateOrderForm.jsx')

const caught = (fn) => {
  try {
    fn()
  } catch (error) {
    return error
  }
  return null
}

const throwsApi = (fn, status, code) => {
  const error = caught(fn)
  assert.ok(error instanceof ApiError, 'expected an ApiError')
  assert.equal(error.status, status)
  assert.equal(error.code, code)
  return error
}

const validBody = () => ({
  customer: { name: ' Rahim Uddin ', phone: '+8801712345678', facebook_thread_url: 'https://www.facebook.com/messages/t/123' },
  location: { division: 'dhaka', district: 'Dhaka', area: 'Mirpur' },
  category: 'Family',
  gender: 'Any',
  rooms: 2,
  move_in_date: '2026-12-15',
  max_budget: 15000,
})

// ---------------------------------------------------------------------------
// Options stay in step with the website form
// ---------------------------------------------------------------------------

const formList = (name) => {
  const match = new RegExp(`const ${name} = \\[([^\\]]*)\\]`).exec(formSource)
  assert.ok(match, `${name} not found in CreateOrderForm.jsx`)
  return [...match[1].matchAll(/'([^']+)'/g)].map((m) => m[1])
}

test('option lists match the /orderhome form', () => {
  assert.deepEqual(DIVISIONS, divisions)
  assert.deepEqual(CATEGORIES, categories)
  assert.deepEqual(GENDERS, formList('GENDER_OPTIONS'))
  assert.deepEqual(BATH_ROOMS, formList('BATH_ROOM_OPTIONS'))
  assert.deepEqual(PREFERENCES.kitchen.values, formList('KITCHEN_OPTIONS'))
  assert.deepEqual(PREFERENCES.gas.values, formList('GAS_OPTIONS'))
  assert.deepEqual(PREFERENCES.living_space.values, formList('LIVING_SPACE_OPTIONS'))
  assert.deepEqual(PREFERENCES.room_sharing.values, formList('SHARING_OPTIONS'))
  assert.deepEqual(PREFERENCES.floor.values, formList('FLOOR_OPTIONS'))
  assert.deepEqual(PREFERENCES.lift.values, formList('BINARY_PREFERENCE_OPTIONS'))
  assert.deepEqual(PREFERENCES.parking.values, formList('BINARY_PREFERENCE_OPTIONS'))
})

test('every allowed value is also allowed by the SQL function', () => {
  const values = [
    ...DIVISIONS, ...CATEGORIES, ...GENDERS, ...BATH_ROOMS,
    ...Object.values(PREFERENCES).flatMap((spec) => spec.values),
  ]
  for (const value of new Set(values)) assert.ok(migration.includes(`'${value}'`), `SQL does not list '${value}'`)
  for (const spec of Object.values(PREFERENCES)) {
    assert.ok(migration.includes(`'${spec.payload}'`), `SQL does not accept payload key ${spec.payload}`)
    assert.ok(migration.includes(`'${spec.stored}'`), `SQL does not store ${spec.stored}`)
  }
})

test('the stored preference keys are the ones the website reads', () => {
  const prefsSource = read('../src/utils/orderPreferences.js')
  for (const spec of Object.values(PREFERENCES)) assert.ok(prefsSource.includes(`'${spec.stored}'`), spec.stored)
  assert.ok(migration.includes("'order_preferences_v1'"))
  assert.ok(prefsSource.includes("'order_preferences_v1'"))
})

test('options() lists every choice an agent needs', () => {
  const result = options()
  assert.deepEqual(result.divisions, DIVISIONS)
  assert.deepEqual(Object.keys(result.preferences), Object.keys(PREFERENCES))
})

// ---------------------------------------------------------------------------
// Create body
// ---------------------------------------------------------------------------

test('a valid body maps to the flat SQL payload', () => {
  const { payload, confirmDuplicate } = parseCreateBody({
    ...validBody(),
    extra_locations: [{ division: 'Dhaka', district: 'Dhaka', area: 'Uttara' }],
    bathrooms: 6,
    preferences: { kitchen: 'attached', lift: 'Required' },
    notes: ' Near metro ',
  })
  assert.equal(confirmDuplicate, false)
  assert.deepEqual(payload, {
    customer_name: 'Rahim Uddin',
    customer_phone: '01712345678',
    facebook_thread_url: 'https://www.facebook.com/messages/t/123',
    division: 'Dhaka',
    district: 'Dhaka',
    area: 'Mirpur',
    extra_locations: [{ division: 'Dhaka', district: 'Dhaka', area: 'Uttara' }],
    category: 'Family',
    gender: 'Any',
    rooms: 2,
    bath_room: '5+',
    max_budget: 15000,
    move_in_date: '2026-12-15',
    kitchen_facility: 'Attached',
    lift_facility: 'Required',
    notes: 'Near metro',
  })
})

test('every payload key the API can send is accepted by the SQL function', () => {
  const { payload } = parseCreateBody({
    ...validBody(),
    customer: { name: 'A', phone: '01712345678', facebook_name: 'A', facebook_thread_url: 'https://m.me/x' },
    extra_locations: [{ district: 'Dhaka' }],
    bathrooms: 1,
    preferences: Object.fromEntries(Object.entries(PREFERENCES).map(([name, spec]) => [name, spec.values[0]])),
    notes: 'x',
  })
  const allowed = /v_allowed constant text\[\] := array\[([^\]]*)\]/.exec(migration)[1]
  const sqlKeys = [...allowed.matchAll(/'([a-z_]+)'/g)].map((m) => m[1])
  assert.deepEqual(Object.keys(payload).sort(), [...sqlKeys].sort())
})

test('required fields are reported together', () => {
  const error = throwsApi(() => parseCreateBody({ customer: { name: 'A' } }), 400, 'VALIDATION_ERROR')
  for (const field of ['customer.phone', 'location', 'category', 'gender', 'rooms', 'max_budget', 'move_in_date']) {
    assert.ok(error.details.some((line) => line.startsWith(field)), `missing error for ${field}`)
  }
})

test('server-owned and unknown fields are rejected', () => {
  for (const field of ['cost', 'status', 'price', 'user_id', 'paid', 'package']) {
    const error = throwsApi(() => parseCreateBody({ ...validBody(), [field]: 1 }), 400, 'VALIDATION_ERROR')
    assert.deepEqual(error.details, [`${field} is set by the server and cannot be sent`])
  }
  assert.deepEqual(
    throwsApi(() => parseCreateBody({ ...validBody(), colour: 'red' }), 400, 'VALIDATION_ERROR').details,
    ['colour is not a known field'],
  )
  assert.deepEqual(
    throwsApi(() => parseCreateBody({ ...validBody(), preferences: { pool: 'Required' } }), 400, 'VALIDATION_ERROR').details,
    ['preferences.pool is not a known field'],
  )
})

test('bad values are rejected', () => {
  const bad = (patch) => throwsApi(() => parseCreateBody({ ...validBody(), ...patch }), 400, 'VALIDATION_ERROR').details
  assert.match(bad({ customer: { name: 'A', phone: '12345' } })[0], /customer\.phone must be a Bangladeshi mobile/)
  assert.match(bad({ location: { division: 'Texas', district: 'D', area: 'A' } })[0], /location\.division must be one of/)
  assert.match(bad({ category: 'Castle' })[0], /category must be one of/)
  assert.match(bad({ rooms: '2' })[0], /rooms must be a whole number/)
  assert.match(bad({ rooms: 0 })[0], /rooms must be a whole number/)
  assert.match(bad({ max_budget: 1.5 })[0], /max_budget must be a whole number/)
  assert.match(bad({ move_in_date: '15/12/2026' })[0], /move_in_date must be a date/)
  assert.match(bad({ extra_locations: [{ division: 'Dhaka' }] })[0], /needs a district or an area/)
  assert.match(bad({ confirm_duplicate: 'yes' })[0], /confirm_duplicate must be true or false/)
  throwsApi(() => parseCreateBody([]), 400, 'VALIDATION_ERROR')
})

test('confirm_duplicate is passed through', () => {
  assert.equal(parseCreateBody({ ...validBody(), confirm_duplicate: true }).confirmDuplicate, true)
})

test('phone normalisation', () => {
  assert.equal(normalizePhone('+880 1712-345678'), '01712345678')
  assert.equal(normalizePhone('8801712345678'), '01712345678')
  assert.equal(normalizePhone('01212345678'), null)
  assert.equal(parsePhoneQuery(new URLSearchParams('phone=%2B8801712345678')), '01712345678')
  throwsApi(() => parsePhoneQuery(new URLSearchParams('')), 400, 'VALIDATION_ERROR')
  throwsApi(() => parsePhoneQuery(new URLSearchParams('phone=123')), 400, 'VALIDATION_ERROR')
  throwsApi(() => parsePhoneQuery(new URLSearchParams('phone=01712345678&status=x')), 400, 'VALIDATION_ERROR')
})

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------

test('routes resolve behind both URLs', () => {
  const id = '0b9c2f8e-1111-4222-8333-444455556666'
  assert.deepEqual(matchRoute('POST', '/functions/v1/order-home/orders'), { name: 'create', orderRef: null })
  assert.deepEqual(matchRoute('GET', '/order-home/orders'), { name: 'byPhone', orderRef: null })
  assert.deepEqual(matchRoute('GET', `/order-home/orders/${id}`), { name: 'get', orderRef: id })
  assert.deepEqual(matchRoute('GET', '/order-home/orders/NT-2026-0001'), { name: 'get', orderRef: 'NT-2026-0001' })
  assert.deepEqual(matchRoute('POST', `/order-home/orders/${id}/payment-link`), { name: 'paymentLink', orderRef: id })
  assert.deepEqual(matchRoute('GET', '/order-home/options'), { name: 'options', orderRef: null })
  assert.deepEqual(matchRoute('GET', '/order-home/openapi.json'), { name: 'openapi', orderRef: null })
})

test('unknown routes and wrong methods are refused', () => {
  throwsApi(() => matchRoute('GET', '/order-home/'), 404, 'NOT_FOUND')
  throwsApi(() => matchRoute('GET', '/order-home/orders/not-an-id'), 404, 'NOT_FOUND')
  throwsApi(() => matchRoute('GET', '/order-home/orders/NT-2026-0001/timeline'), 404, 'NOT_FOUND')
  throwsApi(() => matchRoute('DELETE', '/order-home/orders'), 405, 'METHOD_NOT_ALLOWED')
  throwsApi(() => matchRoute('GET', '/order-home/orders/NT-2026-0001/payment-link'), 405, 'METHOD_NOT_ALLOWED')
  throwsApi(() => matchRoute('POST', '/order-home/options'), 405, 'METHOD_NOT_ALLOWED')
})

// ---------------------------------------------------------------------------
// Response
// ---------------------------------------------------------------------------

test('an order is returned in the shape it was sent', () => {
  const order = serializeOrder({
    order_no: 'NT-2026-0042',
    paid: false,
    payment_link: { code: 'ABCDEFGHJK', amount_bdt: 500, status: 'ACTIVE', created_at: '2026-12-01T10:00:00+00:00', paid_at: null },
    order: {
      id: 'o-1', user_id: null, status: 'pending_payment', cost: 500, division: 'Dhaka', district: 'Dhaka', area: 'Mirpur',
      category: 'Family', rooms: 2, property_need_from: '2026-12-15', max_budget: 15000,
      customer_name: 'Rahim', customer_phone: '01712345678', source: 'messenger', created_by_label: 'muse-1',
      additional_preferences: JSON.stringify({
        version: 'order_preferences_v1',
        primaryRequirements: { gender: 'Any', bathRoom: '5+' },
        additionalRequirements: { kitchenFacility: 'Attached', liftFacility: 'Required' },
        extraLocations: [{ area: 'Uttara', district: 'Dhaka' }],
        notes: 'Near metro',
      }),
    },
  })
  assert.equal(order.id, 'o-1')
  assert.equal(order.order_no, 'NT-2026-0042')
  assert.equal(order.paid, false)
  assert.equal(order.cost_bdt, 500)
  assert.equal(order.created_by, 'muse-1')
  assert.deepEqual(order.customer, {
    name: 'Rahim', phone: '01712345678', facebook_name: null, facebook_thread_url: null, has_website_account: false,
  })
  assert.equal(order.gender, 'Any')
  assert.equal(order.bathrooms, '5+')
  assert.deepEqual(order.preferences, { kitchen: 'Attached', lift: 'Required' })
  assert.deepEqual(order.extra_locations, [{ area: 'Uttara', district: 'Dhaka' }])
  assert.equal(order.notes, 'Near metro')
  assert.equal(order.payment_link.url, 'https://www.newtolet.com/pay/?c=ABCDEFGHJK')
  // The idempotency key never leaves the server.
  assert.ok(!JSON.stringify(order).includes('idempotency'))
})

test('a website order without a contact row or preferences still serialises', () => {
  const order = serializeOrder({ order_no: null, paid: true, payment_link: null, order: { id: 'o-2', user_id: 'u-1', status: 'pending', additional_preferences: 'ground floor please' } })
  assert.equal(order.source, 'website')
  assert.equal(order.customer.has_website_account, true)
  assert.equal(order.customer.phone, null)
  assert.equal(order.notes, 'ground floor please')
  assert.equal(order.payment_link, null)
  assert.equal(order.paid, true)
})

test('the pay URL is the one the SMS sends', () => {
  assert.equal(PAY_URL_BASE, `https://${PAY_LINK_BASE}`)
})

test('the OpenAPI spec covers every route and uses the option lists', () => {
  const spec = openApiSpec()
  assert.deepEqual(Object.keys(spec.paths), ['/options', '/orders', '/orders/{id}', '/orders/{id}/payment-link'])
  const schema = spec.components.schemas.NewOrder
  assert.deepEqual(schema.properties.category.enum, CATEGORIES)
  assert.deepEqual(Object.keys(schema.properties.preferences.properties), Object.keys(PREFERENCES))
  // Every top-level field the spec offers is one the parser accepts.
  const body = validBody()
  for (const key of Object.keys(schema.properties)) {
    const error = caught(() => parseCreateBody({ ...body, [key]: body[key] ?? undefined }))
    assert.ok(!error || !error.details.includes(`${key} is not a known field`), key)
  }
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
  return [...migration.slice(open, end).matchAll(/\b(p_[a-z0-9_]+)\s+([a-z]+)([^,)]*)/g)]
    .map((m) => ({ name: m[1], hasDefault: /\bdefault\b/.test(m[3]) }))
}

test('every agent_* rpc call uses a function and parameter names that exist in the migration', () => {
  const calls = [...indexSource.matchAll(/rpc\(supabase,\s*"(agent_[a-z_]+)",\s*\{([^}]*)\}/g)]
  assert.deepEqual(
    [...new Set(calls.map((call) => call[1]))].sort(),
    ['agent_create_home_order', 'agent_home_order_payment_link', 'agent_home_order_resolve', 'agent_home_order_view', 'agent_home_orders_by_phone'],
  )
  for (const [, fn, body] of calls) {
    const params = sqlParams(fn)
    const sent = [...body.matchAll(/\b(p_[a-z0-9_]+)\s*:/g)].map((m) => m[1])
    for (const name of sent) assert.ok(params.some((param) => param.name === name), `${fn} has no parameter ${name}`)
    for (const param of params) {
      if (!param.hasDefault) assert.ok(sent.includes(param.name), `${fn} call is missing ${param.name}`)
    }
  }
})

test('index.ts never writes to a table directly and never names an amount', () => {
  const code = indexSource.replace(/\/\/.*$/gm, '')
  assert.ok(!/\.(insert|update|upsert|delete)\(/.test(code), 'all writes go through agent_* functions')
  assert.ok(!/\.from\(/.test(code), 'all reads go through agent_* functions')
  assert.ok(!/\bp_[a-z_]*(amount|cost|price)[a-z_]*/.test(code), 'the caller can never choose an amount')
})

test('the agent functions are service-role only and the contact table is closed', () => {
  for (const fn of ['agent_create_home_order', 'agent_home_order_payment_link', 'agent_home_order_view', 'agent_home_order_resolve', 'agent_home_orders_by_phone']) {
    assert.match(migration, new RegExp(`revoke all on function public\\.${fn}\\([^)]*\\) from public, anon, authenticated;`))
    assert.match(migration, new RegExp(`grant execute on function public\\.${fn}\\([^)]*\\) to service_role;`))
  }
  assert.match(migration, /alter table public\.order_contacts enable row level security;/)
  assert.match(migration, /revoke all on public\.order_contacts from public, anon, authenticated;/)
  // The contact must never be a column of public.orders: posted job-feed orders are public rows.
  assert.ok(!/alter table public\.orders add column/.test(migration))
})

test('the price comes from order_home_pricing(), never from the payload', () => {
  const create = migration.slice(migration.indexOf('create or replace function public.agent_create_home_order('), migration.indexOf('create or replace function public.agent_home_order_payment_link('))
  assert.match(create, /order_home_pricing\(\) ->> 'payable_bdt'/)
  assert.ok(!/p_payload\s*->>?\s*'(cost|price|amount|status)'/.test(create))
})
