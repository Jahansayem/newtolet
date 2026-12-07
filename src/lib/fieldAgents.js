// Field agents: pure helpers shared by the admin Agents section and the agent
// portal (/agent, served at agents.newtolet.com). The server
// (20261210090000_field_agents.sql) repeats every rule here; this file only
// gives early, friendly feedback.
//
// "Field agent" is a human who collects listings for commission. It is not
// users.role = 'agent' and not the Muse AI agents of src/lib/agentAccounts.js.
//
// Pure module: no Supabase import, safe for node --test.

export const FIELD_AGENT_MAX_AREAS = 10
export const FIELD_AGENT_STRIKE_LIMIT = 3
export const FIELD_AGENT_OTP_LENGTH = 6

const BD_PHONE_PATTERN = /^01[3-9]\d{8}$/
const NID_PATTERN = /^(\d{10}|\d{13}|\d{17})$/
const REFERRAL_CODE_PATTERN = /^A[A-Z2-9]{6}$/

/** Labels carry the meaning; the Badge variant is only a second cue. */
export const FIELD_AGENT_STATUS_META = Object.freeze({
  pending: { label: 'Waiting for review', variant: 'warning' },
  approved: { label: 'Approved', variant: 'success' },
  // Neutral on purpose: red is kept for strikes, suspension and bans (DESIGN.md, "Red Is Earned").
  rejected: { label: 'Rejected', variant: 'neutral' },
  suspended: { label: 'Suspended', variant: 'danger' },
  banned: { label: 'Banned', variant: 'danger' },
})

export const FIELD_AGENT_STATUS_OPTIONS = Object.freeze(
  Object.entries(FIELD_AGENT_STATUS_META).map(([value, meta]) => ({ value, label: meta.label }))
)

export const getFieldAgentStatusMeta = (status) =>
  FIELD_AGENT_STATUS_META[status] || { label: status || 'Unknown', variant: 'neutral' }

export const PAYOUT_METHODS = Object.freeze([
  { value: 'bkash', label: 'bKash' },
  { value: 'nagad', label: 'Nagad' },
])

export const getPayoutMethodLabel = (method) => PAYOUT_METHODS.find((item) => item.value === method)?.label || method || '—'

/** History rows (field_agent_events.kind) in admin wording. */
export const FIELD_AGENT_EVENT_LABELS = Object.freeze({
  applied: 'Applied',
  reapplied: 'Applied again',
  approved: 'Approved',
  rejected: 'Rejected',
  suspended: 'Suspended',
  reinstated: 'Reinstated',
  banned: 'Banned',
  frozen: 'Balance frozen',
  unfrozen: 'Balance released',
  strike: 'Strike',
  suspension_expired: 'Suspension ended',
  lead_expired: 'Lead returned (no options in time)',
  trust_changed: 'Trust score changed',
})

export const getFieldAgentEventLabel = (kind) => FIELD_AGENT_EVENT_LABELS[kind] || kind || 'Event'

/** PRD section 8: 80-100 normal, 50-79 warning, below 50 suspension. */
export const getTrustBand = (score) => {
  const value = Number(score)
  if (!Number.isFinite(value)) return { key: 'unknown', label: 'No score', variant: 'neutral' }
  if (value >= 80) return { key: 'good', label: 'Good', variant: 'success' }
  if (value >= 50) return { key: 'warning', label: 'Warning', variant: 'warning' }
  return { key: 'low', label: 'Low', variant: 'danger' }
}

/** '017-1234 5678' or '+8801712345678' -> '01712345678'; anything else -> null. */
export const normalizeBdPhone = (value) => {
  const digits = String(value ?? '')
    .replace(/[\s\-()]/g, '')
    .replace(/^\+?88/, '')
  return BD_PHONE_PATTERN.test(digits) ? digits : null
}

/** Strips spaces and dashes; returns null unless 10, 13 or 17 digits remain. */
export const normalizeNid = (value) => {
  const digits = String(value ?? '').replace(/[\s-]/g, '')
  return NID_PATTERN.test(digits) ? digits : null
}

export const normalizeReferralCode = (value) => {
  const code = String(value ?? '').trim().toUpperCase()
  if (!code) return ''
  return REFERRAL_CODE_PATTERN.test(code) ? code : null
}

/** Keeps the last 3 digits: '01712345678' -> '********678'. */
export const maskDigits = (value, visible = 3) => {
  const text = String(value ?? '')
  return text.length > visible ? `${'*'.repeat(text.length - visible)}${text.slice(-visible)}` : text
}

export const areaKey = (area) => `${String(area?.district ?? '').trim()}|${String(area?.upazila ?? '').trim()}`

/** 'Mirpur, Dhaka', or 'All of Dhaka' when no sub-district was picked. */
export const formatArea = (area, { wholeDistrict = (district) => `All of ${district}` } = {}) => {
  const district = String(area?.district ?? '').trim()
  const upazila = String(area?.upazila ?? '').trim()
  if (!district) return ''
  return upazila ? `${upazila}, ${district}` : wholeDistrict(district)
}

/**
 * Adds an area unless it is already covered. Picking a whole district replaces
 * that district's sub-districts; a sub-district is ignored while its whole
 * district is selected. Returns a new array.
 */
export const addArea = (areas, area) => {
  const district = String(area?.district ?? '').trim()
  const upazila = String(area?.upazila ?? '').trim()
  const current = Array.isArray(areas) ? areas : []
  if (!district) return current
  if (!upazila) return [...current.filter((item) => item.district !== district), { district, upazila: '' }]
  if (current.some((item) => item.district === district && (!item.upazila || item.upazila === upazila))) return current
  return [...current, { district, upazila }]
}

export const removeArea = (areas, area) => (Array.isArray(areas) ? areas : []).filter((item) => areaKey(item) !== areaKey(area))

/**
 * Checks the application form. Returns { values, errors }: `values` is what
 * field_agent_apply() receives (minus the image paths), `errors` maps a field
 * name to an error key the portal translates.
 */
export const validateAgentApplication = (form = {}) => {
  const errors = {}
  const fullName = String(form.fullName ?? '').replace(/\s+/g, ' ').trim()
  if (fullName.length < 3 || fullName.length > 80) errors.fullName = 'name'

  const nidNumber = normalizeNid(form.nidNumber)
  if (!nidNumber) errors.nidNumber = 'nid'

  const payoutMethod = PAYOUT_METHODS.some((item) => item.value === form.payoutMethod) ? form.payoutMethod : null
  if (!payoutMethod) errors.payoutMethod = 'payoutMethod'

  const payoutNumber = normalizeBdPhone(form.payoutNumber)
  if (!payoutNumber) errors.payoutNumber = 'payoutNumber'

  const areas = Array.isArray(form.areas) ? form.areas : []
  if (areas.length < 1 || areas.length > FIELD_AGENT_MAX_AREAS) errors.areas = 'areas'

  const referralCode = normalizeReferralCode(form.referralCode)
  if (referralCode === null) errors.referralCode = 'referralCode'

  if (!form.nidFront) errors.nidFront = 'nidFront'
  if (!form.selfie) errors.selfie = 'selfie'

  return {
    values: { fullName, nidNumber, payoutMethod, payoutNumber, areas, referralCode: referralCode || null },
    errors,
    valid: Object.keys(errors).length === 0,
  }
}

/**
 * 'FIELD_AGENT_NID_TAKEN: This NID is ...' -> 'NID_TAKEN'. Returns null for
 * errors that did not come from a field agent function.
 */
export const getFieldAgentErrorCode = (error) => {
  const message = typeof error === 'string' ? error : error?.message || ''
  const match = /FIELD_AGENT_([A-Z_]+):/.exec(message)
  return match ? match[1] : null
}

/** Whole days left on a dated suspension, at least 1; null when there is no date. */
export const suspensionDaysLeft = (suspendedUntil, now = Date.now()) => {
  if (!suspendedUntil) return null
  const until = new Date(suspendedUntil).getTime()
  if (!Number.isFinite(until)) return null
  return Math.max(1, Math.ceil((until - now) / 86400000))
}

// ---------------------------------------------------------------------------
// Phase 2: agent listings and the earnings ledger
// (20261211090000_field_agent_listings.sql).
// ---------------------------------------------------------------------------

/** PRD section 3: a listing needs at least this many photos. */
export const FIELD_AGENT_MIN_PHOTOS = 4

/** field_agent_ledger.kind in admin wording. */
export const LEDGER_KIND_LABELS = Object.freeze({
  unlock: 'Listing unlock',
  house_finding: 'House found',
  ad: 'Ad commission',
  referral_bonus: 'Referral bonus',
  referral_l1: 'Referral level 1',
  referral_l2: 'Referral level 2',
  clawback: 'Taken back',
  opening: 'Opening balance',
  adjustment: 'Adjustment',
})

export const getLedgerKindLabel = (kind) => LEDGER_KIND_LABELS[kind] || kind || 'Earning'

export const LEDGER_STATE_META = Object.freeze({
  pending: { label: 'Pending', variant: 'warning' },
  payable: { label: 'Payable', variant: 'brand' },
  requested: { label: 'Being paid', variant: 'brand' },
  paid: { label: 'Paid', variant: 'success' },
  void: { label: 'Cancelled', variant: 'neutral' },
})

/**
 * Where one ledger entry stands: 'void' (taken back before payout), 'paid',
 * 'requested' (reserved by an open payout), 'pending' (still inside the hold)
 * or 'payable'.
 */
export const getLedgerEntryState = (entry, now = Date.now()) => {
  if (!entry) return 'pending'
  if (entry.voided_at) return 'void'
  if (entry.paid_at) return 'paid'
  if (entry.payout_id) return 'requested'
  const available = new Date(entry.available_at).getTime()
  return Number.isFinite(available) && available > now ? 'pending' : 'payable'
}

/** '৳1,250' or '৳7.50'; a negative amount keeps its sign in front: '-৳10'. */
export const formatTaka = (value) => {
  const amount = Number(value) || 0
  const text = Math.abs(amount).toLocaleString('en-US', { minimumFractionDigits: Number.isInteger(amount) ? 0 : 2, maximumFractionDigits: 2 })
  return `${amount < 0 ? '-' : ''}৳${text}`
}

/**
 * What a reviewer should look at before approving an agent listing. Returns
 * the keys of the problems found: 'photos', 'pin', 'duplicate'.
 */
export const getListingWarnings = (listing) => {
  const warnings = []
  if (Number(listing?.photo_count ?? 0) < FIELD_AGENT_MIN_PHOTOS) warnings.push('photos')
  if (!listing?.has_map_pin) warnings.push('pin')
  if (Number(listing?.duplicate_phone_count ?? 0) > 0) warnings.push('duplicate')
  return warnings
}

export const LISTING_WARNING_LABELS = Object.freeze({
  photos: `Fewer than ${FIELD_AGENT_MIN_PHOTOS} photos`,
  pin: 'No map pin',
  duplicate: 'Owner number already on a live listing',
})

/** properties.status in admin wording for the agent listing queue. */
export const AGENT_LISTING_STATUS_META = Object.freeze({
  pending: { label: 'Waiting for review', variant: 'warning' },
  approved: { label: 'Live', variant: 'success' },
  rejected: { label: 'Rejected', variant: 'neutral' },
})

export const getAgentListingStatusMeta = (status) => AGENT_LISTING_STATUS_META[status] || { label: status || 'Unknown', variant: 'neutral' }

// ---------------------------------------------------------------------------
// Phase 3: leads from paid house-search orders
// (20261212090000_field_agent_leads.sql).
// ---------------------------------------------------------------------------

/** An agent may hold this many unfinished leads at once. */
export const FIELD_AGENT_MAX_OPEN_LEADS = 3
export const LEAD_CODE_LENGTH = 4
export const LEAD_NOTE_MIN_LENGTH = 10

export const LEAD_STATUS_META = Object.freeze({
  open: { label: 'In the pool', variant: 'warning' },
  claimed: { label: 'Claimed', variant: 'brand' },
  options_sent: { label: 'Options sent', variant: 'brand' },
  completed: { label: 'Completed', variant: 'success' },
  cancelled: { label: 'Cancelled', variant: 'neutral' },
})

export const getLeadStatusMeta = (status) => LEAD_STATUS_META[status] || { label: status || 'Unknown', variant: 'neutral' }

/** What an admin may do to a lead in each status (admin_update_field_agent_lead). */
export const LEAD_ADMIN_ACTIONS = Object.freeze({
  open: ['assign', 'cancel'],
  claimed: ['assign', 'release', 'complete', 'cancel'],
  options_sent: ['assign', 'release', 'complete', 'cancel'],
  completed: [],
  cancelled: ['reopen'],
})

export const getLeadAdminActions = (status) => LEAD_ADMIN_ACTIONS[status] || []

/** '৳8,000 – ৳12,000', 'up to ৳12,000', 'from ৳8,000' or null. */
export const formatBudget = (min, max) => {
  const low = Number(min) > 0 ? formatTaka(min) : null
  const high = Number(max) > 0 ? formatTaka(max) : null
  if (low && high) return low === high ? low : `${low} – ${high}`
  if (high) return `up to ${high}`
  if (low) return `from ${low}`
  return null
}

/** Whole minutes until a deadline; 0 when it has passed, null when there is none. */
export const minutesLeft = (deadline, now = Date.now()) => {
  if (!deadline) return null
  const time = new Date(deadline).getTime()
  if (!Number.isFinite(time)) return null
  return Math.max(0, Math.ceil((time - now) / 60000))
}

/**
 * Guesses where an order belongs from its free-text area, for the admin "place"
 * dialog. `divisions` is the location bundle's list. The longest sub-district
 * name found in the text wins, then a district name. Returns
 * { division, district, upazila } (ids/names as in the bundle) or null.
 */
export const guessPlace = (areaText, divisions = []) => {
  const text = String(areaText ?? '').toLowerCase()
  if (!text.trim()) return null
  let best = null
  for (const division of divisions) {
    for (const district of division.districts || []) {
      for (const upazila of district.upazillas || []) {
        const name = String(upazila.name || '')
        if (name.length >= 3 && text.includes(name.toLowerCase()) && (!best || name.length > best.upazila.length)) {
          best = { division: division.id, district: district.name, upazila: name }
        }
      }
    }
  }
  if (best) return best
  for (const division of divisions) {
    for (const district of division.districts || []) {
      const name = String(district.name || '')
      if (name.length >= 3 && text.includes(name.toLowerCase())) return { division: division.id, district: name, upazila: '' }
    }
  }
  return null
}

// ---------------------------------------------------------------------------
// Phase 4: payouts and referral earnings
// (20261213090000_field_agent_payouts.sql).
// ---------------------------------------------------------------------------

export const PAYOUT_STATUS_META = Object.freeze({
  requested: { label: 'To pay', variant: 'warning' },
  paid: { label: 'Paid', variant: 'success' },
  rejected: { label: 'Rejected', variant: 'neutral' },
})

export const getPayoutStatusMeta = (status) => PAYOUT_STATUS_META[status] || { label: status || 'Unknown', variant: 'neutral' }

export const PAYOUT_SOURCE_LABELS = Object.freeze({ request: 'Agent request', weekly: 'Weekly batch' })

/** 'abc 123-x' -> 'ABC123X'; null unless 6 to 40 letters and digits remain. */
export const normalizeTrxId = (value) => {
  const trx = String(value ?? '').replace(/\s/g, '').toUpperCase()
  return /^[A-Z0-9]{6,40}$/.test(trx) ? trx : null
}

/**
 * The Thursday (as 'YYYY-MM-DD', Asia/Dhaka) of the payout week `now` falls in.
 * A payout week runs Thursday to Wednesday, so on a Wednesday this is last week's Thursday.
 */
export const payoutWeekThursday = (now = Date.now()) => {
  // Dhaka is UTC+6 all year (no daylight saving).
  const dhaka = new Date(new Date(now).getTime() + 6 * 3600000)
  const isoDow = dhaka.getUTCDay() === 0 ? 7 : dhaka.getUTCDay()
  dhaka.setUTCDate(dhaka.getUTCDate() - ((isoDow - 4 + 7) % 7))
  return dhaka.toISOString().slice(0, 10)
}

// ---------------------------------------------------------------------------
// Phase 5: automatic trust score and ad links
// (20261214090000_field_agent_trust_ads.sql).
// ---------------------------------------------------------------------------

/** field_agent_events.reason of a 'trust_changed' row, in admin wording. */
export const TRUST_REASON_LABELS = Object.freeze({
  listing_approved: 'Listing approved',
  listing_rejected: 'Listing rejected',
  strike: 'Strike',
  lead_completed: 'Lead completed',
  refund: 'Customer refunded an unlock',
})

/** 'Trust +1, now 96: Listing approved' for a trust_changed history row. */
export const describeTrustChange = (event) => {
  const change = Number(event?.data?.change)
  const score = event?.data?.score
  const reason = TRUST_REASON_LABELS[event?.reason] || event?.reason || ''
  const amount = Number.isFinite(change) ? `${change > 0 ? '+' : ''}${change}` : ''
  return `Trust ${amount}${score === undefined || score === null ? '' : `, now ${score}`}${reason ? `: ${reason}` : ''}`.replace(/\s+/g, ' ').trim()
}

// ---------------------------------------------------------------------------
// Queue timing (PRODUCT.md: an item waiting more than 24 hours is overdue).
// ---------------------------------------------------------------------------

export const OVERDUE_HOURS = 24

/** True when something has been waiting since `since` for more than 24 hours. */
export const isWaitingOverdue = (since, now = Date.now()) => {
  if (!since) return false
  const time = new Date(since).getTime()
  return Number.isFinite(time) && now - time > OVERDUE_HOURS * 3600000
}

/**
 * Where an agent stands against the time they have to send a customer options:
 *   none    no deadline (options already sent, or the lead is not claimed)
 *   ok      more than an hour left
 *   soon    an hour or less left (gold flag)
 *   missed  the deadline has passed (red flag)
 * `minutes` is the whole minutes left, 0 once missed.
 */
export const leadDeadlineState = (respondBy, now = Date.now()) => {
  const minutes = minutesLeft(respondBy, now)
  if (minutes === null) return { state: 'none', minutes: null }
  if (minutes === 0) return { state: 'missed', minutes: 0 }
  return { state: minutes <= 60 ? 'soon' : 'ok', minutes }
}

/** '45 min', '3 h 20 min'. */
export const formatMinutes = (minutes) => {
  const total = Math.max(0, Math.round(Number(minutes) || 0))
  if (total < 60) return `${total} min`
  const rest = total % 60
  return rest ? `${Math.floor(total / 60)} h ${rest} min` : `${Math.floor(total / 60)} h`
}
