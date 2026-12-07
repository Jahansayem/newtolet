// Field agents (admin): server-paginated list over the field_agents_admin view
// + RPC-backed mutations (20261210090000_field_agents.sql). Agents apply through
// the portal (src/services/fieldAgentService.js); nothing here creates one.

import { supabase } from '../supabaseClient'
import { runAdminListQuery } from './adminQuery'
import { callAdminRpc } from './adminRpc'
import { invalidateAdminSnapshots } from './adminCache'
import { fail, ok } from './adminResult'

export const FIELD_AGENTS_DOMAIN = 'field-agents'
export const FIELD_AGENTS_VIEW = 'field_agents_admin'

export const FIELD_AGENT_LIST_COLUMNS = `
  id, user_id, agent_code, full_name, phone, nid_number, nid_front_path, nid_back_path, selfie_path,
  payout_method, payout_number, status, status_reason, suspended_until, balance_frozen, freeze_reason,
  trust_score, strikes, submitted_at, reviewed_at, approved_at, created_at,
  user_email, user_name, referrer_name, referrer_code, areas, referred_count
`

const SEARCH_COLUMNS = ['full_name', 'phone', 'agent_code', 'nid_number', 'payout_number', 'user_email', 'area_text']

const after = (result) => {
  if (!result.error) invalidateAdminSnapshots(FIELD_AGENTS_DOMAIN)
  return result
}

/** listFieldAgents({ page, pageSize, sort, search, filters: { status, frozen } }) */
export const listFieldAgents = ({ page = 1, pageSize = 20, sort, filters = {}, search = '' } = {}, { signal } = {}) =>
  runAdminListQuery({
    table: FIELD_AGENTS_VIEW,
    columns: FIELD_AGENT_LIST_COLUMNS,
    page,
    pageSize,
    sort: sort || { column: 'submitted_at', dir: 'desc' },
    sortable: ['submitted_at', 'full_name', 'status', 'trust_score', 'strikes'],
    filters: { status: filters.status, balance_frozen: filters.frozen ? true : undefined },
    filterSpec: { status: { op: 'eq' }, balance_frozen: { op: 'eq' } },
    search,
    searchColumns: SEARCH_COLUMNS,
    signal,
  })

/** { pending, approved, rejected, suspended, banned, frozen } */
export const getFieldAgentCounts = ({ signal } = {}) => callAdminRpc('admin_field_agent_counts', {}, { signal })

export const reviewFieldAgent = async (agentId, { approve, reason = null }) =>
  after(await callAdminRpc('admin_review_field_agent', { p_agent_id: agentId, p_approve: approve, p_reason: reason }))

/** action: 'suspend' | 'reinstate' | 'ban'. days only applies to 'suspend' (null = until reinstated). */
export const setFieldAgentStatus = async (agentId, { action, reason, days = null, clearStrikes = false }) =>
  after(
    await callAdminRpc('admin_set_field_agent_status', {
      p_agent_id: agentId,
      p_action: action,
      p_reason: reason,
      p_days: days,
      p_clear_strikes: clearStrikes,
    })
  )

export const setFieldAgentFreeze = async (agentId, { frozen, reason }) =>
  after(await callAdminRpc('admin_set_field_agent_freeze', { p_agent_id: agentId, p_frozen: frozen, p_reason: reason }))

export const addFieldAgentStrike = async (agentId, reason) =>
  after(await callAdminRpc('admin_add_field_agent_strike', { p_agent_id: agentId, p_reason: reason }))

/** Status changes, strikes and freezes of one agent, newest first. */
export const listFieldAgentEvents = async (agentId, { signal } = {}) => {
  try {
    let query = supabase
      .from('field_agent_events')
      .select('id, kind, reason, actor_label, data, created_at')
      .eq('agent_id', agentId)
      .order('created_at', { ascending: false })
      .order('id', { ascending: false })
      .limit(50)
    if (signal) query = query.abortSignal(signal)
    const { data, error } = await query
    if (error) return fail(error)
    return ok(data || [])
  } catch (error) {
    return fail(error)
  }
}

/**
 * Ten-minute links to the agent's KYC images in the private id-documents
 * bucket: { nidFront, nidBack, selfie } (a missing image is null).
 */
export const getFieldAgentDocumentLinks = async (agent, expiresInSeconds = 600) => {
  const entries = [
    ['nidFront', agent?.nid_front_path],
    ['nidBack', agent?.nid_back_path],
    ['selfie', agent?.selfie_path],
  ].filter(([, path]) => Boolean(path))
  if (!entries.length) return ok({ nidFront: null, nidBack: null, selfie: null })
  try {
    const { data, error } = await supabase.storage
      .from('id-documents')
      .createSignedUrls(entries.map(([, path]) => path), expiresInSeconds)
    if (error) return fail(error)
    const links = { nidFront: null, nidBack: null, selfie: null }
    entries.forEach(([key], index) => {
      links[key] = data?.[index]?.signedUrl || null
    })
    return ok(links)
  } catch (error) {
    return fail(error)
  }
}

// ---------------------------------------------------------------------------
// Phase 2: agent listings, wallet and settings (20261211090000_field_agent_listings.sql)
// ---------------------------------------------------------------------------
export const FIELD_AGENT_LISTINGS_DOMAIN = 'field-agent-listings'
export const FIELD_AGENT_LISTINGS_VIEW = 'field_agent_listings_admin'

export const FIELD_AGENT_LISTING_COLUMNS = `
  id, property_id_number, category, property_type, area, sub_area, state_district, rent_amount_bdt, is_rent_negotiable,
  contact_number, has_map_pin, status, moderation_reason, is_active, created_at, reviewed_at,
  field_agent_id, agent_name, agent_code, agent_phone, agent_status, agent_strikes,
  photo_count, duplicate_phone_count, unlocks, earned_bdt
`

const afterListing = (result) => {
  if (!result.error) {
    invalidateAdminSnapshots(FIELD_AGENT_LISTINGS_DOMAIN)
    // The Properties tab and its pending badge show the same rows.
    invalidateAdminSnapshots('properties')
  }
  return result
}

/** listFieldAgentListings({ page, pageSize, sort, search, filters: { status, agentId } }) */
export const listFieldAgentListings = ({ page = 1, pageSize = 20, sort, filters = {}, search = '' } = {}, { signal } = {}) =>
  runAdminListQuery({
    table: FIELD_AGENT_LISTINGS_VIEW,
    columns: FIELD_AGENT_LISTING_COLUMNS,
    page,
    pageSize,
    sort: sort || { column: 'created_at', dir: 'desc' },
    sortable: ['created_at', 'status', 'unlocks', 'earned_bdt', 'rent_amount_bdt'],
    filters: { status: filters.status, field_agent_id: filters.agentId },
    filterSpec: { status: { op: 'eq' }, field_agent_id: { op: 'eq' } },
    search,
    searchColumns: ['property_id_number', 'area', 'state_district', 'contact_number', 'agent_name', 'agent_code', 'agent_phone'],
    signal,
  })

/** Approve or reject through the same RPC the Properties tab uses, so the audit trail is one. */
export const reviewFieldAgentListing = async (propertyId, { approve, reason = null }) =>
  afterListing(
    await callAdminRpc('admin_set_property_status', {
      p_property_ids: [propertyId],
      p_status: approve ? 'approved' : 'rejected',
      p_reason: reason,
    })
  )

/** Rejects the listing, takes back what it earned and gives the agent a strike. */
export const markFieldAgentListingFake = async (propertyId, reason) => {
  const result = afterListing(await callAdminRpc('admin_mark_field_agent_listing_fake', { p_property_id: propertyId, p_reason: reason }))
  if (!result.error) invalidateAdminSnapshots(FIELD_AGENTS_DOMAIN)
  return result
}

/** { balances: { pending, payable, paid }, listings, live_listings, entries } */
export const getFieldAgentWallet = (agentId, { signal } = {}) => callAdminRpc('admin_field_agent_wallet', { p_agent_id: agentId }, { signal })

/** { unlock_commission_bdt, hold_hours, updated_at, unlock_cost_credits } */
export const getFieldAgentSettings = ({ signal } = {}) => callAdminRpc('admin_get_field_agent_settings', {}, { signal })

/**
 * patch keys: unlock_commission_bdt, hold_hours, house_finding_fee_bdt,
 * lead_claim_minutes, lead_response_hours. Needs 20261212090000_field_agent_leads.sql.
 */
export const updateFieldAgentSettings = (patch) => callAdminRpc('admin_update_field_agent_settings', { p_patch: patch })

// ---------------------------------------------------------------------------
// Phase 3: leads (20261212090000_field_agent_leads.sql)
// ---------------------------------------------------------------------------
export const FIELD_AGENT_LEADS_DOMAIN = 'field-agent-leads'
export const FIELD_AGENT_LEAD_CANDIDATES_DOMAIN = 'field-agent-lead-candidates'

export const FIELD_AGENT_LEAD_COLUMNS = `
  id, order_id, district, upazila, status, agent_id, opened_at, district_wide_at, claimed_at, respond_by,
  options_note, options_sent_at, completed_at, completed_by_label, fee_bdt, cancelled_at, cancel_reason,
  code_sent_at, code_sends, created_by_label, created_at, updated_at, excluded_count,
  order_no, order_status, customer_name, customer_phone, area, rooms, budget_min, budget_max, move_in_date,
  tenant_type, requirement_notes, agent_name, agent_code, agent_phone, agent_trust_score
`

export const FIELD_AGENT_LEAD_CANDIDATE_COLUMNS = `
  id, order_no, status, customer_name, customer_phone, area, rooms, budget_min, budget_max, move_in_date,
  tenant_type, requirement_notes, payment_verified_at, created_at
`

const afterLead = (result) => {
  if (!result.error) {
    invalidateAdminSnapshots(FIELD_AGENT_LEADS_DOMAIN)
    invalidateAdminSnapshots(FIELD_AGENT_LEAD_CANDIDATES_DOMAIN)
  }
  return result
}

/** listFieldAgentLeads({ page, pageSize, sort, search, filters: { status } }); status may be a list. */
export const listFieldAgentLeads = ({ page = 1, pageSize = 20, sort, filters = {}, search = '' } = {}, { signal } = {}) =>
  runAdminListQuery({
    table: 'field_agent_leads_admin',
    columns: FIELD_AGENT_LEAD_COLUMNS,
    page,
    pageSize,
    sort: sort || { column: 'updated_at', dir: 'desc' },
    sortable: ['updated_at', 'created_at', 'status', 'respond_by'],
    filters: { status: filters.status ? String(filters.status).split(',') : undefined },
    filterSpec: { status: { op: 'in' } },
    search,
    searchColumns: ['order_no', 'customer_name', 'customer_phone', 'area', 'district', 'upazila', 'agent_name', 'agent_code'],
    signal,
  })

/** Paid orders that have not been sent to agents yet. */
export const listFieldAgentLeadCandidates = ({ page = 1, pageSize = 20, sort, search = '' } = {}, { signal } = {}) =>
  runAdminListQuery({
    table: 'field_agent_lead_candidates_admin',
    columns: FIELD_AGENT_LEAD_CANDIDATE_COLUMNS,
    page,
    pageSize,
    sort: sort || { column: 'payment_verified_at', dir: 'asc' },
    sortable: ['payment_verified_at', 'created_at'],
    search,
    searchColumns: ['order_no', 'customer_name', 'customer_phone', 'area'],
    signal,
  })

/** { needs_place, open, in_progress, completed } */
export const getFieldAgentLeadCounts = ({ signal } = {}) => callAdminRpc('admin_field_agent_lead_counts', {}, { signal })

export const createFieldAgentLead = async (orderId, { district, upazila = '' }) =>
  afterLead(await callAdminRpc('admin_create_field_agent_lead', { p_order_id: orderId, p_district: district, p_upazila: upazila }))

/** action: 'assign' (needs agentId) | 'release' | 'cancel' | 'complete' | 'reopen' (each needs a reason). */
export const updateFieldAgentLead = async (leadId, { action, reason = null, agentId = null }) => {
  const result = afterLead(
    await callAdminRpc('admin_update_field_agent_lead', { p_lead_id: leadId, p_action: action, p_reason: reason, p_agent_id: agentId })
  )
  // Completing pays the agent; releasing can change a trust score.
  if (!result.error) invalidateAdminSnapshots(FIELD_AGENTS_DOMAIN)
  return result
}

// ---------------------------------------------------------------------------
// Phase 4: payouts (20261213090000_field_agent_payouts.sql)
// ---------------------------------------------------------------------------
export const FIELD_AGENT_PAYOUTS_DOMAIN = 'field-agent-payouts'

export const FIELD_AGENT_PAYOUT_COLUMNS = `
  id, agent_id, amount_bdt, status, source, payout_method, payout_number, trx_id, reject_reason,
  requested_at, paid_at, reviewed_by_label, created_at,
  agent_name, agent_code, agent_phone, agent_status, agent_balance_frozen, agent_trust_score, entries
`

const afterPayout = (result) => {
  if (!result.error) {
    invalidateAdminSnapshots(FIELD_AGENT_PAYOUTS_DOMAIN)
    invalidateAdminSnapshots(FIELD_AGENTS_DOMAIN)
  }
  return result
}

/** listFieldAgentPayouts({ page, pageSize, sort, search, filters: { status, method: 'bkash' | 'nagad' } }) */
export const listFieldAgentPayouts = ({ page = 1, pageSize = 20, sort, filters = {}, search = '' } = {}, { signal } = {}) =>
  runAdminListQuery({
    table: 'field_agent_payouts_admin',
    columns: FIELD_AGENT_PAYOUT_COLUMNS,
    page,
    pageSize,
    sort: sort || { column: 'requested_at', dir: 'asc' },
    sortable: ['requested_at', 'paid_at', 'amount_bdt', 'status'],
    filters: { status: filters.status, payout_method: filters.method },
    filterSpec: { status: { op: 'eq' }, payout_method: { op: 'eq' } },
    search,
    searchColumns: ['agent_name', 'agent_code', 'agent_phone', 'payout_number', 'trx_id'],
    signal,
  })

/** { requested, requested_bdt, paid_7d, paid_7d_bdt, paid_bdt, last_weekly_batch } */
export const getFieldAgentPayoutCounts = ({ signal } = {}) => callAdminRpc('admin_field_agent_payout_counts', {}, { signal })

/** Marks a payout paid. The transfer must already have been sent; trxId is its bKash / Nagad TrxID. */
export const payFieldAgentPayout = async (payoutId, trxId) =>
  afterPayout(await callAdminRpc('admin_review_field_agent_payout', { p_payout_id: payoutId, p_decision: 'paid', p_trx_id: trxId }))

/** Rejects a payout; the money returns to the agent's Payable balance. */
export const rejectFieldAgentPayout = async (payoutId, reason) =>
  afterPayout(await callAdminRpc('admin_review_field_agent_payout', { p_payout_id: payoutId, p_decision: 'rejected', p_reason: reason }))

/**
 * Creates a payout for every eligible agent. Without `force` the server only does
 * it once per Thursday-to-Wednesday week. Resolves to { created, ran, week }.
 */
export const runFieldAgentWeeklyBatch = async ({ force = false } = {}) =>
  afterPayout(await callAdminRpc('admin_run_field_agent_weekly_batch', { p_force: force }))

/**
 * Photos of several listings in one request, for the agent listing review queue:
 * { [propertyId]: [imageUrl, ...] } in display order (the first is the main photo).
 * Admins can read every listing's photos; nothing is written.
 */
export const listFieldAgentListingPhotos = async (propertyIds = [], { signal } = {}) => {
  const ids = [...new Set(propertyIds)].filter(Boolean)
  if (!ids.length) return ok({})
  try {
    let query = supabase
      .from('property_images')
      .select('property_id, image_url, is_thumbnail, display_order')
      .in('property_id', ids)
      .order('display_order', { ascending: true })
    if (signal) query = query.abortSignal(signal)
    const { data, error } = await query
    if (error) return fail(error)
    const byListing = {}
    for (const row of data || []) {
      const list = (byListing[row.property_id] = byListing[row.property_id] || [])
      // The main photo leads even when its display_order was never set.
      if (row.is_thumbnail) list.unshift(row.image_url)
      else list.push(row.image_url)
    }
    return ok(byListing)
  } catch (error) {
    return fail(error)
  }
}
