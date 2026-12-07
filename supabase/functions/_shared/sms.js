// SMS wording and helpers for the sms-outbox Edge Function, which sends order and payment
// texts through SMS Gate (https://sms-gate.app). Plain JS without Deno imports so
// `node --test` can load it.
//
// To change what a text says, edit SMS_TEMPLATES below. Plain English letters, digits and
// basic punctuation fit 160 characters in one SMS part. Bangla or emoji switch the whole
// message to 67 characters per part, and the phone's SIM pays for every part, so a Bangla
// text is capped at two parts (134 characters).

/** One SMS part in the GSM-7 alphabet. */
export const SMS_MAX_LENGTH = 160

/** Two SMS parts when the text has Bangla or other non-ASCII characters. */
export const SMS_MAX_LENGTH_UNICODE = 134

/** The longest text the worker will send: 160 plain, 134 with any non-ASCII character. */
export function maxLengthFor(text) {
  return /^[\x20-\x7e]*$/.test(String(text ?? '')) ? SMS_MAX_LENGTH : SMS_MAX_LENGTH_UNICODE
}

/** Queued texts older than this are dropped instead of arriving late. */
export const SMS_MAX_AGE_SECONDS = 6 * 60 * 60

/** SMS Gate refuses a ttl under 5 seconds; never hand it a message about to expire. */
export const SMS_MIN_TTL_SECONDS = 300

const cleanOrderNo = (value) => String(value ?? '').replace(/[^A-Za-z0-9-]/g, '').slice(0, 24)

const wholeNumber = (value) => {
  const number = Number(value)
  return Number.isFinite(number) && number > 0 ? Math.round(number) : 0
}

const BANGLA_DIGITS = '০১২৩৪৫৬৭৮৯'

/** 500 -> '৫০০'. */
export const toBanglaDigits = (value) => String(value ?? '').replace(/[0-9]/g, (digit) => BANGLA_DIGITS[digit])

// Payment link codes are 10 characters from A-Z and 2-9 (payment_link_new_code in the database).
const cleanLinkCode = (value) => String(value ?? '').toUpperCase().replace(/[^A-Z2-9]/g, '').slice(0, 10)

// One-time codes are 6 digits (field_agent_request_phone_otp in the database).
const cleanOtp = (value) => String(value ?? '').replace(/[^0-9]/g, '').slice(0, 6)

// District and upazila names are plain English in the location list; anything else is dropped
// so the text stays one plain SMS part.
const cleanPlace = (value) => String(value ?? '').replace(/[^A-Za-z .'-]/g, '').replace(/\s+/g, ' ').trim().slice(0, 30)

const cleanTrx = (value) => String(value ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 40)

/** Where field agents log in. */
export const AGENT_PORTAL_URL = 'agents.newtolet.com'

/** Where a customer pays a payment link. The bare domain only redirects here. */
export const PAY_LINK_BASE = 'www.newtolet.com/pay/?c='

/**
 * Template name -> function(payload) -> text. The names are the ones the triggers in
 * supabase/migrations/20261130090000_sms_outbox.sql and 20261130120000_sms_payment_link.sql
 * write to sms_outbox.template;
 * tests/sms.test.mjs fails if the two lists drift apart.
 */
export const SMS_TEMPLATES = {
  order_received: (p) =>
    `NewTolet: We received your home search order ${cleanOrderNo(p.order_no)}. Our team will contact you soon.`,
  order_payment_verified: (p) =>
    `NewTolet: Payment for order ${cleanOrderNo(p.order_no)} is verified. We are now working on your home search. Thank you.`,
  order_matched: (p) =>
    `NewTolet: Good news! We found a match for your order ${cleanOrderNo(p.order_no)}. Our team will call you with the details.`,
  order_completed: (p) =>
    `NewTolet: Your order ${cleanOrderNo(p.order_no)} is completed. Thank you for using NewTolet.`,
  order_cancelled: (p) =>
    `NewTolet: Your order ${cleanOrderNo(p.order_no)} has been cancelled. If this is a mistake, please contact us at www.newtolet.com`,
  order_refunded: (p) =>
    `NewTolet: The refund for your order ${cleanOrderNo(p.order_no)} has been processed. Thank you.`,
  payment_credited: (p) => {
    const amount = wholeNumber(p.amount)
    const credits = wholeNumber(p.credits)
    const added = credits ? ` ${credits} credit${credits === 1 ? '' : 's'} added to your account.` : ''
    return `NewTolet: We received your payment of Tk ${amount}.${added} Thank you.`
  },
  // Bangla, two SMS parts. Sent when an admin creates a payment link.
  payment_link: (p) =>
    `NewTolet: বাসা খোঁজার ফি ${toBanglaDigits(wholeNumber(p.amount))} টাকা। ৭ দিনে বাসা না পেলে টাকা ফেরত। পেমেন্ট করুন: ${PAY_LINK_BASE}${cleanLinkCode(p.code)}`,
  // Bangla, two SMS parts. Sent when a payment made through a payment link is credited.
  payment_link_paid: (p) =>
    `NewTolet: আপনার ${toBanglaDigits(wholeNumber(p.amount))} টাকা পেমেন্ট আমরা পেয়েছি। আপনার কাঙ্ক্ষিত বাসাটি খুব শীঘ্রই খুঁজে দেওয়া হবে।`,
  // Field agents (supabase/migrations/20261210090000_field_agents.sql). The code is valid for 10 minutes.
  agent_phone_otp: (p) =>
    `NewTolet: ${cleanOtp(p.code)} is your agent verification code. It is valid for 10 minutes. Do not share it with anyone.`,
  agent_approved: () =>
    `NewTolet: Your field agent account is approved. Log in at ${AGENT_PORTAL_URL} to start working.`,
  agent_rejected: () =>
    `NewTolet: Your field agent application needs changes. Log in at ${AGENT_PORTAL_URL} to see the reason and apply again.`,
  // Leads (supabase/migrations/20261212090000_field_agent_leads.sql).
  agent_new_lead: (p) => {
    const place = cleanPlace(p.place)
    return `NewTolet: A paid customer needs a home${place ? ` in ${place}` : ''}. Open ${AGENT_PORTAL_URL} to take the job.`
  },
  agent_lead_assigned: () =>
    `NewTolet: A paid customer job was assigned to you. Open ${AGENT_PORTAL_URL} now to see the details.`,
  // Sent to a home owner who paid an agent's ad link (20261214090000_field_agent_trust_ads.sql).
  agent_ad_paid: (p) => {
    const days = wholeNumber(p.days)
    return `NewTolet: We received your payment of Tk ${wholeNumber(p.amount)}. Your home ad is now shown at the top${days ? ` for ${days} days` : ''}. Thank you.`
  },
  // Payouts (supabase/migrations/20261213090000_field_agent_payouts.sql).
  agent_payout_paid: (p) =>
    `NewTolet: Tk ${wholeNumber(p.amount)} was sent to your payout number. TrxID ${cleanTrx(p.trx)}. Thank you for your work.`,
  // Sent to the customer, who gives the 4 digits to the agent once the home is confirmed.
  agent_lead_code: (p) =>
    `NewTolet: ${cleanOtp(p.code).slice(0, 4)} is your home confirmation code. Give it to our agent only after you have confirmed your home.`,
}

/** Returns the message text, or null when the template name is unknown. */
export function buildSmsText(template, payload = {}) {
  if (!Object.hasOwn(SMS_TEMPLATES, String(template))) return null
  const build = SMS_TEMPLATES[template]
  return build(payload && typeof payload === 'object' ? payload : {}).replace(/\s+/g, ' ').trim()
}

/**
 * '01712345678' (how the database stores numbers) -> '+8801712345678' (what SMS Gate
 * needs). Also accepts 8801..., +8801... and spaces or dashes. Returns null for anything
 * that is not a Bangladeshi mobile number.
 */
export function toBdE164(phone) {
  const digits = String(phone ?? '').replace(/[\s\-()]/g, '').replace(/^\+?88/, '')
  return /^01[3-9]\d{8}$/.test(digits) ? `+88${digits}` : null
}

/** Shows only the last 3 digits, for logs. */
export function maskPhone(phone) {
  const text = String(phone ?? '')
  return text.length > 3 ? `${'*'.repeat(text.length - 3)}${text.slice(-3)}` : '***'
}

/**
 * The id sent to SMS Gate for an outbox row. It is the same on every retry, and SMS Gate
 * answers 409 to an id it has already seen, so a retry can never send the text twice.
 * The creation time is included so ids stay unique if the table is ever recreated.
 */
export function gatewayMessageId(row) {
  const created = Math.floor(new Date(row.created_at).getTime() / 1000)
  const stamp = Number.isFinite(created) && created > 0 ? created.toString(36) : '0'
  return `nt-${row.id}-${stamp}`.slice(0, 36)
}

/** Seconds SMS Gate may keep trying for, or null when the row is already too old to send. */
export function remainingTtlSeconds(row, now = Date.now()) {
  const created = new Date(row.created_at).getTime()
  if (!Number.isFinite(created)) return SMS_MAX_AGE_SECONDS
  const left = SMS_MAX_AGE_SECONDS - Math.floor((now - created) / 1000)
  return left >= SMS_MIN_TTL_SECONDS ? left : null
}

// Retry waits after a failed hand-off to SMS Gate. They add up to under the 6-hour
// maximum age, so a row either reaches SMS Gate or is dropped as stale.
const RETRY_DELAYS_MINUTES = [1, 5, 15, 60, 120]

export const MAX_ATTEMPTS = RETRY_DELAYS_MINUTES.length + 1

export function nextRetryDelayMinutes(attempts) {
  const index = Math.max(0, Number(attempts) - 1)
  return index < RETRY_DELAYS_MINUTES.length ? RETRY_DELAYS_MINUTES[index] : null
}

/**
 * SMS Gate message state -> sms_outbox status. Pending and Processed mean the phone has
 * not finished yet, so the row stays 'accepted' and is checked again later.
 */
export function outboxStatusForGatewayState(state) {
  switch (String(state ?? '')) {
    case 'Sent':
      return 'sent'
    case 'Delivered':
      return 'delivered'
    case 'Failed':
    case 'Cancelled':
      return 'failed'
    default:
      return 'accepted'
  }
}
