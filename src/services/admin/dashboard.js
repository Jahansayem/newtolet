// Dashboard metrics and queue counts: head counts only, never full-table
// fetches, with per-metric error reporting.

import { supabase } from '../supabaseClient'
import { fail, isMissingSchemaError, logAdminError, normalizeSupabaseError, ok, withHttpStatus } from './adminResult'
import { ADMIN_QUEUE_COUNTS_KEY, readAdminSnapshot, writeAdminSnapshot } from './adminCache'

const PAYMENT_AWAITING_RAW = ['awaiting_admin_approval']
const isoDaysAgo = (days) => new Date(Date.now() - days * 86400000).toISOString()

/** { value: number|null, error: AdminError|null } */
export const headCount = async (table, apply = (q) => q, { signal } = {}) => {
  try {
    let query = supabase.from(table).select('id', { count: 'exact', head: true })
    query = apply(query) || query
    if (signal && typeof query.abortSignal === 'function') query = query.abortSignal(signal)
    const { count, error, status } = await query
    if (error) return { value: null, error: normalizeSupabaseError(withHttpStatus(error, status)) }
    return { value: count ?? 0, error: null }
  } catch (error) {
    return { value: null, error: normalizeSupabaseError(error) }
  }
}

const METRIC_SPECS = {
  users: {
    total: () => headCount('users'),
    active: () => headCount('users', (q) => q.eq('is_active', true)),
    admins: () => headCount('users', (q) => q.eq('is_admin', true)),
    new7d: () => headCount('users', (q) => q.gte('created_at', isoDaysAgo(7))),
    new30d: () => headCount('users', (q) => q.gte('created_at', isoDaysAgo(30))),
  },
  properties: {
    total: () => headCount('properties'),
    approved: () => headCount('properties', (q) => q.eq('status', 'approved')),
    pending: () => headCount('properties', (q) => q.eq('status', 'pending')),
    // Waiting for review longer than 24h: shown as overdue on the dashboard.
    pendingOverdue: () => headCount('properties', (q) => q.eq('status', 'pending').lt('created_at', isoDaysAgo(1))),
    rejected: () => headCount('properties', (q) => q.eq('status', 'rejected')),
    new7d: () => headCount('properties', (q) => q.gte('created_at', isoDaysAgo(7))),
    new30d: () => headCount('properties', (q) => q.gte('created_at', isoDaysAgo(30))),
  },
  orders: {
    total: () => headCount('orders'),
    pendingPayment: () => headCount('orders', (q) => q.eq('status', 'pending_payment')),
    confirmed: () => headCount('orders', (q) => q.eq('status', 'confirmed')),
    new7d: () => headCount('orders', (q) => q.gte('created_at', isoDaysAgo(7))),
  },
  payments: {
    awaiting: () => headCount('payment_transactions', (q) => q.in('status', PAYMENT_AWAITING_RAW)),
    credited7d: () => headCount('payment_transactions', (q) => q.in('status', ['credited', 'paid', 'success']).gte('created_at', isoDaysAgo(7))),
    failed7d: () => headCount('payment_transactions', (q) => q.eq('status', 'failed').gte('created_at', isoDaysAgo(7))),
  },
  inquiries: {
    pending: () => headCount('property_inquiries', (q) => q.eq('status', 'pending')),
  },
  feedback: {
    total: () => headCount('feedback'),
    pending: () => headCount('feedback', (q) => q.eq('status', 'pending')),
    pendingOverdue: () => headCount('feedback', (q) => q.eq('status', 'pending').lt('created_at', isoDaysAgo(1))),
  },
  refunds: {
    requested: () => headCount('contact_unlock_refund_requests', (q) => q.eq('status', 'requested')),
  },
  // Field agent queues (prd-field-agents.md). Each has an over-24h twin for the red flag.
  // Admins without the permission read 0 rows; a database without the tables reports an error.
  agents: {
    applications: () => headCount('field_agents', (q) => q.eq('status', 'pending')),
    applicationsOverdue: () => headCount('field_agents', (q) => q.eq('status', 'pending').lt('submitted_at', isoDaysAgo(1))),
    listings: () => headCount('field_agent_listings_admin', (q) => q.eq('status', 'pending')),
    listingsOverdue: () => headCount('field_agent_listings_admin', (q) => q.eq('status', 'pending').lt('created_at', isoDaysAgo(1))),
    needsPlace: () => headCount('field_agent_lead_candidates_admin'),
    needsPlaceOverdue: () => headCount('field_agent_lead_candidates_admin', (q) => q.lt('payment_verified_at', isoDaysAgo(1))),
    payouts: () => headCount('field_agent_payouts', (q) => q.eq('status', 'requested')),
    payoutsOverdue: () => headCount('field_agent_payouts', (q) => q.eq('status', 'requested').lt('requested_at', isoDaysAgo(1))),
  },
  customerOrders: {
    // Needs attention: a payment claim waiting for verification, or an overdue
    // follow-up on an open order. Admins without orders.manage read 0 rows.
    attention: () =>
      headCount('customer_orders_enriched', (q) =>
        q
          .is('deleted_at', null)
          .or(`claims_awaiting_verification.gt.0,and(follow_up_at.lt."${new Date().toISOString()}",status.not.in.(COMPLETED,REFUNDED,CANCELLED,SELF_SERVICE))`)
      ),
    // Open orders whose follow-up time has passed (the dashboard's red "overdue" flag).
    overdue: () =>
      headCount('customer_orders_enriched', (q) =>
        q
          .is('deleted_at', null)
          .lt('follow_up_at', new Date().toISOString())
          .not('status', 'in', '(COMPLETED,REFUNDED,CANCELLED,SELF_SERVICE)')
      ),
  },
}

/**
 * Returns { data: { metrics, flat..., generatedAt }, error, partial }.
 * `metrics.<group>.<name>` = { value, error }. Flat legacy keys
 * (totalUsers, activeUsers, totalProperties, pendingProperties, totalOrders,
 * totalFeedback) are kept for components that still read them.
 */
export const getDashboardStats = async () => {
  const jobs = []
  for (const [group, specs] of Object.entries(METRIC_SPECS)) {
    for (const [name, run] of Object.entries(specs)) jobs.push({ group, name, run })
  }
  const settled = await Promise.allSettled(jobs.map((job) => job.run()))
  const metrics = {}
  let failed = 0
  let firstError = null
  settled.forEach((result, index) => {
    const { group, name } = jobs[index]
    metrics[group] = metrics[group] || {}
    const value = result.status === 'fulfilled' ? result.value : { value: null, error: normalizeSupabaseError(result.reason) }
    if (value.error) {
      failed += 1
      firstError = firstError || value.error
    }
    metrics[group][name] = value
  })
  const v = (group, name) => metrics[group]?.[name]?.value ?? 0
  // Work-waiting counts keep null when they could not be read: showing 0 there would
  // tell an admin a queue is clear when nobody knows.
  const waiting = (group, name) => metrics[group]?.[name]?.value ?? null
  const data = {
    metrics,
    generatedAt: new Date().toISOString(),
    totalUsers: v('users', 'total'),
    activeUsers: v('users', 'active'),
    adminUsers: v('users', 'admins'),
    totalProperties: v('properties', 'total'),
    pendingProperties: waiting('properties', 'pending'),
    totalOrders: v('orders', 'total'),
    totalFeedback: v('feedback', 'total'),
    // Work-waiting figures for the dashboard's "Needs action now" band. null = could not be read.
    approvedProperties: v('properties', 'approved'),
    pendingPropertiesOverdue: v('properties', 'pendingOverdue'),
    pendingFeedback: metrics.feedback?.pending?.value ?? null,
    pendingFeedbackOverdue: v('feedback', 'pendingOverdue'),
    awaitingPayments: metrics.payments?.awaiting?.value ?? null,
    failedPayments7d: v('payments', 'failed7d'),
    pendingInquiries: metrics.inquiries?.pending?.value ?? null,
    customerOrdersAttention: metrics.customerOrders?.attention?.value ?? null,
    customerOrdersOverdue: v('customerOrders', 'overdue'),
    newUsers7d: v('users', 'new7d'),
    newOrders7d: v('orders', 'new7d'),
    agentApplications: waiting('agents', 'applications'),
    agentApplicationsOverdue: v('agents', 'applicationsOverdue'),
    agentListings: waiting('agents', 'listings'),
    agentListingsOverdue: v('agents', 'listingsOverdue'),
    agentLeadsToPlace: waiting('agents', 'needsPlace'),
    agentLeadsToPlaceOverdue: v('agents', 'needsPlaceOverdue'),
    agentPayouts: waiting('agents', 'payouts'),
    agentPayoutsOverdue: v('agents', 'payoutsOverdue'),
    // True when the field agent tables are not on this database yet: the dashboard then
    // leaves the agent queues out instead of showing them as failed.
    agentQueuesMissing: isMissingSchemaError(metrics.agents?.applications?.error),
  }
  const allFailed = failed === jobs.length
  if (failed > 0) logAdminError('dashboard', firstError)
  return { ...ok(data), error: allFailed ? firstError : null, partial: failed > 0 && !allFailed, failedCount: failed }
}

let queueCountsMemory = { value: null, at: 0 }
let queueCountsInflight = null
const QUEUE_TTL_MS = 30000

/** Pending queue counts for sidebar badges and dashboard tiles (30 s memory TTL). */
export const getAdminQueueCounts = async ({ force = false } = {}) => {
  const now = Date.now()
  if (!force && queueCountsMemory.value && now - queueCountsMemory.at < QUEUE_TTL_MS) {
    return ok(queueCountsMemory.value)
  }
  if (queueCountsInflight) return queueCountsInflight
  queueCountsInflight = (async () => {
    const [properties, payments, refunds, inquiries, feedback, customerOrders, agentApplications, agentListings, agentLeads, agentPayouts] = await Promise.all([
      METRIC_SPECS.properties.pending(),
      METRIC_SPECS.payments.awaiting(),
      METRIC_SPECS.refunds.requested(),
      METRIC_SPECS.inquiries.pending(),
      METRIC_SPECS.feedback.pending(),
      METRIC_SPECS.customerOrders.attention(),
      METRIC_SPECS.agents.applications(),
      METRIC_SPECS.agents.listings(),
      METRIC_SPECS.agents.needsPlace(),
      METRIC_SPECS.agents.payouts(),
    ])
    const core = { properties, payments, refunds, inquiries, feedback, customerOrders }
    const agents = { agentApplications, agentListings, agentLeads, agentPayouts }
    const errors = Object.values(core).map((p) => p.error).filter(Boolean)
    // The agent tables may not exist on an older database; that alone is not a failure.
    const agentErrors = Object.values(agents).map((p) => p.error).filter((error) => error && !isMissingSchemaError(error))
    const counts = buildQueueCounts({ ...core, ...agents })
    queueCountsInflight = null
    if (errors.length === Object.keys(core).length) {
      return fail(errors[0])
    }
    errors.push(...agentErrors)
    queueCountsMemory = { value: counts, at: Date.now() }
    writeAdminSnapshot(ADMIN_QUEUE_COUNTS_KEY, counts)
    return { ...ok(counts), partial: errors.length > 0 }
  })()
  return queueCountsInflight
}

/**
 * Sidebar badge counts from the per-queue results ({ value, error } each). A queue that
 * could not be read is null, never 0, so no badge is shown for it; `total` adds up
 * only what was read.
 */
export const buildQueueCounts = (parts, now = new Date()) => {
  const read = (part) => (part && !part.error && typeof part.value === 'number' ? part.value : null)
  const counts = {
    pendingProperties: read(parts.properties),
    awaitingPayments: read(parts.payments),
    requestedRefunds: read(parts.refunds),
    pendingInquiries: read(parts.inquiries),
    pendingFeedback: read(parts.feedback),
    customerOrdersAttention: read(parts.customerOrders),
    agentApplications: read(parts.agentApplications),
    agentListings: read(parts.agentListings),
    agentLeadsToPlace: read(parts.agentLeads),
    agentPayouts: read(parts.agentPayouts),
    generatedAt: now.toISOString(),
  }
  counts.total = Object.entries(counts).reduce((sum, [key, value]) => (key !== 'generatedAt' && typeof value === 'number' ? sum + value : sum), 0)
  return counts
}

export const readQueueCountsSnapshot = () => readAdminSnapshot(ADMIN_QUEUE_COUNTS_KEY)
export const resetQueueCountsMemory = () => {
  queueCountsMemory = { value: null, at: 0 }
}
