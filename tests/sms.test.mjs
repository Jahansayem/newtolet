import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import {
  MAX_ATTEMPTS,
  SMS_MAX_AGE_SECONDS,
  PAY_LINK_BASE,
  SMS_MAX_LENGTH,
  SMS_MAX_LENGTH_UNICODE,
  SMS_MIN_TTL_SECONDS,
  SMS_TEMPLATES,
  buildSmsText,
  gatewayMessageId,
  maskPhone,
  maxLengthFor,
  nextRetryDelayMinutes,
  outboxStatusForGatewayState,
  remainingTtlSeconds,
  toBanglaDigits,
  toBdE164,
} from '../supabase/functions/_shared/sms.js'

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8')
const migration = read('../supabase/migrations/20261130090000_sms_outbox.sql')
const linkMigration = read('../supabase/migrations/20261130120000_sms_payment_link.sql')
const agentMigration = [
  read('../supabase/migrations/20261210090000_field_agents.sql'),
  read('../supabase/migrations/20261212090000_field_agent_leads.sql'),
  read('../supabase/migrations/20261213090000_field_agent_payouts.sql'),
  read('../supabase/migrations/20261214090000_field_agent_trust_ads.sql'),
].join('\n')

// Written in Bangla on purpose; every other template is plain English.
const BANGLA_TEMPLATES = ['payment_link', 'payment_link_paid']

// The longest values a template can receive.
const WORST_CASE = { order_no: 'NT-2026-999999', amount: 9999999, credits: 99999, code: 'ABCDEFGH23', place: "Cox's Bazar Sadar Upazila North-East", trx: 'A'.repeat(40), days: 365 }

test('toBdE164 converts stored numbers to the +880 form SMS Gate needs', () => {
  assert.equal(toBdE164('01712345678'), '+8801712345678')
  assert.equal(toBdE164('8801712345678'), '+8801712345678')
  assert.equal(toBdE164('+8801712345678'), '+8801712345678')
  assert.equal(toBdE164('017-1234 5678'), '+8801712345678')
})

test('toBdE164 rejects anything that is not a Bangladeshi mobile number', () => {
  for (const bad of ['', null, undefined, '1712345678', '01212345678', '0171234567', '017123456789', '+14155550100', 'abc']) {
    assert.equal(toBdE164(bad), null, String(bad))
  }
})

test('every English template fits one plain-text SMS part, even with the longest values', () => {
  for (const name of Object.keys(SMS_TEMPLATES).filter((key) => !BANGLA_TEMPLATES.includes(key))) {
    const text = buildSmsText(name, WORST_CASE)
    assert.ok(text.length <= SMS_MAX_LENGTH, `${name} is ${text.length} characters`)
    // Letters, digits and basic punctuation only: anything else can switch the whole
    // message to 70-character parts or count double.
    assert.match(text, /^[A-Za-z0-9 .,!?:'\-/]+$/, name)
    assert.match(text, /^NewTolet: /, name)
  }
})

test('the Bangla payment link text fits two SMS parts and carries the amount and link', () => {
  const text = buildSmsText('payment_link', { amount: 500, code: 'ABCDE23456' })
  assert.equal(
    text,
    'NewTolet: বাসা খোঁজার ফি ৫০০ টাকা। ৭ দিনে বাসা না পেলে টাকা ফেরত। পেমেন্ট করুন: www.newtolet.com/pay/?c=ABCDE23456',
  )
  assert.ok(text.endsWith(`${PAY_LINK_BASE}ABCDE23456`))
  // 500000 is the largest amount a payment link allows.
  const longest = buildSmsText('payment_link', { amount: 500000, code: 'ABCDEFGH23' })
  assert.ok(longest.length <= SMS_MAX_LENGTH_UNICODE, `${longest.length} characters`)
  assert.equal(maxLengthFor(longest), SMS_MAX_LENGTH_UNICODE)
  assert.equal(maxLengthFor('NewTolet: test message.'), SMS_MAX_LENGTH)
})

test('the Bangla payment received text fits two SMS parts and carries the amount', () => {
  assert.equal(
    buildSmsText('payment_link_paid', { amount: '500.00', credits: 0 }),
    'NewTolet: আপনার ৫০০ টাকা পেমেন্ট আমরা পেয়েছি। আপনার কাঙ্ক্ষিত বাসাটি খুব শীঘ্রই খুঁজে দেওয়া হবে।',
  )
  const longest = buildSmsText('payment_link_paid', { amount: 500000 })
  assert.ok(longest.length <= SMS_MAX_LENGTH_UNICODE, `${longest.length} characters`)
})

test('a payment link payment gets the Bangla text and nothing can send two texts for one payment', () => {
  assert.match(linkMigration, /then 'payment_link_paid' else 'payment_credited' end/)
  assert.match(linkMigration, /to_jsonb\(new\) ->> 'payment_link_id'/)
  assert.doesNotMatch(linkMigration, /new\.payment_link_id/)
  assert.equal(linkMigration.match(/'payment-credited:' \|\| new\.id/g)?.length, 1)
})

test('payment link code is cleaned and amounts use Bangla digits', () => {
  assert.equal(toBanglaDigits(1250), '১২৫০')
  const text = buildSmsText('payment_link', { amount: '250', code: 'abcde23456&x=<script>' })
  assert.match(text, /২৫০ টাকা/)
  assert.ok(text.endsWith('?c=ABCDE23456'))
  assert.doesNotMatch(text, /[<>&]/)
})

test('order templates name the order; a missing value never prints "undefined"', () => {
  assert.match(buildSmsText('order_received', { order_no: 'NT-2026-0042' }), /order NT-2026-0042\./)
  for (const name of Object.keys(SMS_TEMPLATES)) {
    assert.doesNotMatch(buildSmsText(name, {}), /undefined|null|NaN/, name)
    assert.doesNotMatch(buildSmsText(name, null), /undefined|null|NaN/, name)
  }
})

test('order numbers are stripped to safe characters', () => {
  const text = buildSmsText('order_completed', { order_no: 'NT-1 http://evil.example <b>' })
  assert.doesNotMatch(text, /[<>]|http:/)
})

test('payment text mentions credits only when some were added', () => {
  assert.equal(
    buildSmsText('payment_credited', { amount: '500.00', credits: 10 }),
    'NewTolet: We received your payment of Tk 500. 10 credits added to your account. Thank you.',
  )
  assert.match(buildSmsText('payment_credited', { amount: 100, credits: 1 }), / 1 credit added /)
  assert.equal(buildSmsText('payment_credited', { amount: 500, credits: 0 }), 'NewTolet: We received your payment of Tk 500. Thank you.')
})

test('unknown template returns null so the worker skips the row', () => {
  assert.equal(buildSmsText('nope', {}), null)
  assert.equal(buildSmsText('constructor', {}), null)
  assert.equal(buildSmsText('toString', {}), null)
})

test('the triggers and the template list name the same templates', () => {
  const fromSql = new Set([...`${migration}\n${linkMigration}\n${agentMigration}`.matchAll(/(?:then |, )'((?:order|payment|agent)_[a-z_]+)'/g)].map((match) => match[1]))
  assert.deepEqual([...fromSql].sort(), Object.keys(SMS_TEMPLATES).sort())
})

test('the queue is service-role only and the triggers cannot block an order or payment', () => {
  assert.match(migration, /alter table public\.sms_outbox enable row level security/)
  assert.match(migration, /revoke all on public\.sms_outbox from anon, authenticated/)
  assert.doesNotMatch(migration, /create policy/i)
  assert.equal(migration.match(/exception when others then/g)?.length, 2)
  assert.equal(linkMigration.match(/exception when others then/g)?.length, 2)
  assert.match(linkMigration, /to_regclass\('public\.payment_links'\) is not null/)
})

test('gatewayMessageId is stable per row, unique per creation time and within 36 characters', () => {
  const row = { id: 42, created_at: '2026-11-30T10:00:00Z' }
  assert.equal(gatewayMessageId(row), gatewayMessageId({ ...row }))
  assert.notEqual(gatewayMessageId(row), gatewayMessageId({ id: 42, created_at: '2026-11-30T10:00:01Z' }))
  assert.match(gatewayMessageId(row), /^nt-42-[0-9a-z]+$/)
  assert.ok(gatewayMessageId({ id: 9007199254740991, created_at: '2099-01-01T00:00:00Z' }).length <= 36)
})

test('remainingTtlSeconds counts down from 6 hours and stops before the gateway minimum', () => {
  const now = Date.parse('2026-11-30T12:00:00Z')
  assert.equal(remainingTtlSeconds({ created_at: '2026-11-30T12:00:00Z' }, now), SMS_MAX_AGE_SECONDS)
  assert.equal(remainingTtlSeconds({ created_at: '2026-11-30T11:00:00Z' }, now), SMS_MAX_AGE_SECONDS - 3600)
  assert.equal(remainingTtlSeconds({ created_at: '2026-11-30T06:00:00Z' }, now), null)
  const nearlyStale = new Date(now - (SMS_MAX_AGE_SECONDS - SMS_MIN_TTL_SECONDS + 1) * 1000).toISOString()
  assert.equal(remainingTtlSeconds({ created_at: nearlyStale }, now), null)
})

test('retries back off, stop after MAX_ATTEMPTS and finish inside the 6-hour window', () => {
  assert.equal(nextRetryDelayMinutes(1), 1)
  assert.equal(nextRetryDelayMinutes(MAX_ATTEMPTS), null)
  let total = 0
  for (let attempt = 1; attempt < MAX_ATTEMPTS; attempt += 1) {
    const delay = nextRetryDelayMinutes(attempt)
    assert.ok(delay > 0)
    total += delay
  }
  assert.ok(total * 60 < SMS_MAX_AGE_SECONDS)
})

test('gateway states map to outbox statuses', () => {
  assert.equal(outboxStatusForGatewayState('Pending'), 'accepted')
  assert.equal(outboxStatusForGatewayState('Processed'), 'accepted')
  assert.equal(outboxStatusForGatewayState('Sent'), 'sent')
  assert.equal(outboxStatusForGatewayState('Delivered'), 'delivered')
  assert.equal(outboxStatusForGatewayState('Failed'), 'failed')
  assert.equal(outboxStatusForGatewayState('Cancelled'), 'failed')
  assert.equal(outboxStatusForGatewayState(undefined), 'accepted')
})

test('maskPhone keeps only the last three digits', () => {
  assert.equal(maskPhone('01712345678'), '********678')
  assert.equal(maskPhone(''), '***')
})
