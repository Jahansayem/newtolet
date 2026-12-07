'use client'

import React from 'react'

/**
 * The compact needs-action band that opens every queue section: the count
 * that needs action as a gold figure, what it counts, and the calm line when
 * the queue is clear. Driven by the same counts as the sidebar badges.
 *
 * A count that could not be read shows a dash and "Not counted", never 0.
 */
const BAND_COPY = {
  pendingProperties: { one: 'listing to review', many: 'listings to review', clear: 'No listings waiting for review' },
  pendingFeedback: { one: 'feedback message to read', many: 'feedback messages to read', clear: 'No new feedback' },
  customerOrdersAttention: { one: 'customer order needs attention', many: 'customer orders need attention', clear: 'No customer orders need attention' },
  pendingInquiries: { one: 'inquiry to answer', many: 'inquiries to answer', clear: 'No inquiries waiting' },
  agentApplications: { one: 'agent application to review', many: 'agent applications to review', clear: 'No applications waiting' },
  agentListings: { one: 'agent listing to check', many: 'agent listings to check', clear: 'No agent listings waiting' },
  agentLeadsToPlace: { one: 'paid order needs a place', many: 'paid orders need a place', clear: 'Every paid order has a place' },
  agentPayouts: { one: 'payout request to pay', many: 'payout requests to pay', clear: 'No payout requests waiting' },
  awaitingPayments: { one: 'top-up to confirm', many: 'top-ups to confirm', clear: 'No top-ups waiting' },
  requestedRefunds: { one: 'refund request to decide', many: 'refund requests to decide', clear: 'No refund requests waiting' },
}

export default function SectionBand({ badgeKey, counts }) {
  const copy = BAND_COPY[badgeKey]
  if (!copy) return null
  const value = counts ? counts[badgeKey] : undefined
  const counted = typeof value === 'number'
  const waiting = counted && value > 0

  return (
    <section aria-label="Needs action" className="ui-band ui-band-compact mb-6 flex flex-wrap items-center gap-x-5 gap-y-2 px-5 py-4 sm:px-6">
      <p className={`text-4xl tabular-nums ${waiting ? 'ui-band-figure' : 'font-bold leading-none text-white'}`}>
        {counted ? value.toLocaleString('en-US') : <span aria-hidden="true">–</span>}
      </p>
      <div className="min-w-0 flex-1">
        <p className="text-base font-semibold text-white">
          {counted ? (waiting ? (value === 1 ? copy.one : copy.many) : 'Queue clear') : 'Not counted'}
        </p>
        <p className="ui-band-muted text-caption">
          {counted
            ? waiting
              ? 'Oldest first. The count updates as you work.'
              : `${copy.clear}. New ones appear here as they arrive.`
            : 'This queue could not be read just now. The list below is still correct.'}
        </p>
      </div>
    </section>
  )
}
