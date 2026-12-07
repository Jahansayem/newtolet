'use client'

import React, { useEffect, useState } from 'react'
import { FiAlertTriangle, FiCheck, FiLock, FiSlash, FiUnlock, FiUserCheck, FiX } from 'react-icons/fi'
import { getFieldAgentDocumentLinks, getFieldAgentWallet, listFieldAgentEvents } from '../../../services/admin/fieldAgents'
import {
  FIELD_AGENT_STRIKE_LIMIT,
  LEDGER_STATE_META,
  describeTrustChange,
  formatArea,
  formatTaka,
  getFieldAgentEventLabel,
  getFieldAgentStatusMeta,
  getLedgerEntryState,
  getLedgerKindLabel,
  getPayoutMethodLabel,
  getTrustBand,
} from '../../../lib/fieldAgents'
import ActionMenu from '../../ui/ActionMenu'
import Badge from '../../ui/Badge'
import Button from '../../ui/Button'
import Dialog from '../../ui/Dialog'
import InlineAlert from '../../ui/InlineAlert'
import KeyValueList from '../../ui/KeyValueList'
import { SkeletonRows } from '../../ui/Skeleton'

const formatDateTime = (value) =>
  value ? new Date(value).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—'

const DOCUMENTS = [
  { key: 'nidFront', label: 'NID front' },
  { key: 'nidBack', label: 'NID back' },
  { key: 'selfie', label: 'Selfie' },
]

/** KYC images open through 10-minute signed links; nothing is public. */
const Documents = ({ agent }) => {
  const [state, setState] = useState({ status: 'loading', links: null, error: null })
  const agentId = agent.id
  const paths = `${agent.nid_front_path}|${agent.nid_back_path}|${agent.selfie_path}`

  useEffect(() => {
    let cancelled = false
    setState({ status: 'loading', links: null, error: null })
    void getFieldAgentDocumentLinks(agent).then((result) => {
      if (cancelled) return
      setState(result.error ? { status: 'error', links: null, error: result.error } : { status: 'ready', links: result.data, error: null })
    })
    return () => {
      cancelled = true
    }
    // The agent object is a new reference on every list refresh; reload only when the images change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agentId, paths])

  if (state.status === 'error') {
    return <InlineAlert variant="danger">The KYC images could not be opened: {state.error.message}</InlineAlert>
  }

  return (
    <ul className="grid grid-cols-1 gap-3 sm:grid-cols-3">
      {DOCUMENTS.map((document) => {
        const link = state.links?.[document.key]
        return (
          <li key={document.key} className="min-w-0">
            <p className="mb-1 text-caption font-semibold uppercase tracking-wide text-muted">{document.label}</p>
            {state.status === 'loading' ? (
              <div className="aspect-[4/3] animate-pulse rounded-[var(--radius-card)] bg-canvas" aria-hidden="true" />
            ) : link ? (
              <a href={link} target="_blank" rel="noreferrer" className="block overflow-hidden rounded-[var(--radius-card)] border border-line" aria-label={`Open ${document.label} in a new tab`}>
                <img src={link} alt={`${document.label} of ${agent.full_name}`} className="aspect-[4/3] w-full object-cover" loading="lazy" />
              </a>
            ) : (
              <div className="flex aspect-[4/3] items-center justify-center rounded-[var(--radius-card)] border border-dashed border-line text-caption text-muted">Not provided</div>
            )}
          </li>
        )
      })}
    </ul>
  )
}

const History = ({ agentId, refreshToken }) => {
  const [state, setState] = useState({ status: 'loading', rows: [], error: null })

  useEffect(() => {
    const controller = new AbortController()
    void listFieldAgentEvents(agentId, { signal: controller.signal }).then((result) => {
      if (controller.signal.aborted) return
      setState(result.error ? { status: 'error', rows: [], error: result.error } : { status: 'ready', rows: result.data, error: null })
    })
    return () => controller.abort()
  }, [agentId, refreshToken])

  if (state.status === 'loading') return <SkeletonRows rows={3} cols={2} />
  if (state.status === 'error') return <InlineAlert variant="danger">History could not be loaded: {state.error.message}</InlineAlert>
  if (!state.rows.length) return <p className="text-sm text-muted">No history yet.</p>

  return (
    <ol className="divide-y divide-line">
      {state.rows.map((event) => (
        <li key={event.id} className="py-2.5 first:pt-0 last:pb-0">
          <p className="text-sm font-semibold text-ink">
            {event.kind === 'trust_changed' ? describeTrustChange(event) : getFieldAgentEventLabel(event.kind)}
            {event.kind === 'strike' && event.data?.strikes ? ` ${event.data.strikes} of ${FIELD_AGENT_STRIKE_LIMIT}` : ''}
            {event.kind === 'suspended' && event.data?.days ? ` for ${event.data.days} day${event.data.days === 1 ? '' : 's'}` : ''}
          </p>
          {event.reason && event.kind !== 'trust_changed' ? <p className="text-sm text-ink">{event.reason}</p> : null}
          <p className="text-caption text-muted">
            {event.actor_label} · {formatDateTime(event.created_at)}
          </p>
        </li>
      ))}
    </ol>
  )
}

/** Balances and the newest ledger entries. Empty until the agent's first listing earns. */
const Wallet = ({ agentId, refreshToken }) => {
  const [state, setState] = useState({ status: 'loading', data: null, error: null })

  useEffect(() => {
    const controller = new AbortController()
    void getFieldAgentWallet(agentId, { signal: controller.signal }).then((result) => {
      if (controller.signal.aborted) return
      setState(result.error ? { status: 'error', data: null, error: result.error } : { status: 'ready', data: result.data, error: null })
    })
    return () => controller.abort()
  }, [agentId, refreshToken])

  if (state.status === 'loading') return <SkeletonRows rows={2} cols={3} />
  if (state.status === 'error') {
    // Phase 1 database without the ledger migration: say so instead of showing an error.
    if (state.error.code === 'MISSING_RPC') return <p className="text-sm text-muted">The earnings ledger is not set up on this database yet.</p>
    return <InlineAlert variant="danger">Earnings could not be loaded: {state.error.message}</InlineAlert>
  }

  const { balances, entries = [], listings = 0, live_listings: liveListings = 0 } = state.data || {}
  return (
    <div className="space-y-3">
      <KeyValueList
        columns={2}
        items={[
          { label: 'Pending (on hold)', value: formatTaka(balances?.pending) },
          { label: 'Payable', value: formatTaka(balances?.payable) },
          ...(Number(balances?.requested) ? [{ label: 'In a payout waiting to be sent', value: formatTaka(balances.requested) }] : []),
          { label: 'Paid', value: formatTaka(balances?.paid) },
          { label: 'Listings', value: `${liveListings} live of ${listings} submitted` },
        ]}
      />
      {entries.length ? (
        <ul className="divide-y divide-line rounded-[var(--radius-card)] border border-line">
          {entries.map((entry) => {
            const meta = LEDGER_STATE_META[getLedgerEntryState(entry)]
            return (
              <li key={entry.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
                <div className="min-w-0">
                  <p className="text-ink">
                    {getLedgerKindLabel(entry.kind)}
                    {entry.property_id_number ? <span className="font-mono text-caption text-muted"> · {entry.property_id_number}</span> : null}
                  </p>
                  <p className="text-caption text-muted">
                    {formatDateTime(entry.created_at)}
                    {entry.void_reason || entry.note ? ` · ${entry.void_reason || entry.note}` : ''}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <span className={`font-semibold tabular-nums ${entry.voided_at ? 'text-muted line-through' : 'text-ink'}`}>{formatTaka(entry.amount_bdt)}</span>
                  <Badge variant={meta.variant}>{meta.label}</Badge>
                </div>
              </li>
            )
          })}
        </ul>
      ) : (
        <p className="text-sm text-muted">No earnings yet.</p>
      )}
    </div>
  )
}

/**
 * One agent: KYC details and images, working areas, history, and the actions
 * the current status allows. Each action opens its own reason dialog in the
 * parent section (onAction(kind, agent)).
 */
const FieldAgentDetailDialog = ({ agent, onClose, canManage = false, onAction, busy = false, refreshToken = 0 }) => {
  if (!agent) return null

  const status = getFieldAgentStatusMeta(agent.status)
  const trust = getTrustBand(agent.trust_score)
  const areas = Array.isArray(agent.areas) ? agent.areas : []
  const act = (kind) => () => onAction?.(kind, agent)

  const actions = []
  if (canManage) {
    if (agent.status === 'pending' || agent.status === 'rejected') {
      actions.push(
        <Button key="approve" variant="primary" icon={<FiCheck />} busy={busy} onClick={act('approve')}>
          Approve
        </Button>
      )
    }
    if (agent.status === 'pending') {
      actions.push(
        <Button key="reject" variant="danger-outline" icon={<FiX />} onClick={act('reject')}>
          Reject
        </Button>
      )
    }
    if (agent.status === 'approved' || agent.status === 'suspended') {
      actions.push(
        <Button key="strike" variant="secondary" icon={<FiAlertTriangle />} onClick={act('strike')}>
          Add strike
        </Button>
      )
    }
    if (agent.status === 'suspended' || agent.status === 'banned') {
      actions.push(
        <Button key="reinstate" variant="primary" icon={<FiUserCheck />} onClick={act('reinstate')}>
          Reinstate
        </Button>
      )
    }
    // Suspending, freezing and banning are rare and hard on the agent: they sit behind
    // "More" so they are never one slip away from Approve or Add strike.
    const more = [
      agent.status === 'approved' ? { key: 'suspend', label: 'Suspend', icon: <FiSlash />, onSelect: act('suspend') } : null,
      agent.status !== 'pending' && agent.status !== 'rejected' && agent.status !== 'banned'
        ? agent.balance_frozen
          ? { key: 'unfreeze', label: 'Release balance', icon: <FiUnlock />, onSelect: act('unfreeze') }
          : { key: 'freeze', label: 'Freeze balance', icon: <FiLock />, onSelect: act('freeze') }
        : null,
      agent.status === 'approved' || agent.status === 'suspended' ? { key: 'ban', label: 'Ban agent', icon: <FiSlash />, tone: 'danger', onSelect: act('ban') } : null,
    ].filter(Boolean)
    if (more.length) actions.push(<ActionMenu key="more" label="More" items={more} placement="top" />)
  }

  return (
    <Dialog
      open
      onClose={onClose}
      size="xl"
      title={agent.full_name}
      description={`Agent ${agent.agent_code} · applied ${formatDateTime(agent.submitted_at)}`}
      footer={actions.length ? <div className="flex flex-wrap justify-end gap-2">{actions}</div> : null}
    >
      <div className="space-y-6">
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant={status.variant}>{status.label}</Badge>
          {agent.balance_frozen ? <Badge variant="danger">Balance frozen</Badge> : null}
          <Badge variant={trust.variant}>
            Trust {agent.trust_score} · {trust.label}
          </Badge>
          <Badge variant={agent.strikes > 0 ? 'danger' : 'neutral'}>
            {agent.strikes} of {FIELD_AGENT_STRIKE_LIMIT} strikes
          </Badge>
        </div>

        {agent.status_reason ? (
          <InlineAlert variant={agent.status === 'rejected' ? 'warning' : 'danger'} title={agent.status === 'rejected' ? 'Rejection reason (the agent sees this)' : 'Reason'}>
            {agent.status_reason}
            {agent.status === 'suspended' ? ` · ${agent.suspended_until ? `ends ${formatDateTime(agent.suspended_until)}` : 'until an admin reinstates'}` : ''}
          </InlineAlert>
        ) : null}
        {agent.balance_frozen && agent.freeze_reason ? <p className="ui-note text-sm">Freeze reason: {agent.freeze_reason}</p> : null}

        <section aria-label="KYC details">
          <KeyValueList
            columns={2}
            items={[
              { label: 'Phone (verified by SMS)', value: agent.phone },
              { label: 'NID number', value: agent.nid_number },
              { label: 'Payout', value: `${getPayoutMethodLabel(agent.payout_method)} · ${agent.payout_number}` },
              { label: 'Login account', value: [agent.user_name, agent.user_email].filter(Boolean).join(' · ') || agent.user_id },
              { label: 'Referred by', value: agent.referrer_code ? `${agent.referrer_name} (${agent.referrer_code})` : 'Nobody' },
              { label: 'Agents referred', value: String(agent.referred_count ?? 0) },
              { label: 'Reviewed', value: agent.reviewed_at ? formatDateTime(agent.reviewed_at) : 'Not yet' },
              { label: 'Approved', value: agent.approved_at ? formatDateTime(agent.approved_at) : 'Not yet' },
            ]}
          />
        </section>

        <section aria-label="Working areas">
          <h3 className="mb-2 text-sm font-semibold text-ink">Working areas</h3>
          {areas.length ? (
            <ul className="flex flex-wrap gap-2">
              {areas.map((area) => (
                <li key={`${area.district}|${area.upazila}`}>
                  <Badge variant="neutral">{formatArea(area)}</Badge>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-muted">No areas chosen.</p>
          )}
        </section>

        {agent.status !== 'pending' && agent.status !== 'rejected' ? (
          <section aria-label="Earnings">
            <h3 className="mb-2 text-sm font-semibold text-ink">Earnings</h3>
            <Wallet agentId={agent.id} refreshToken={refreshToken} />
          </section>
        ) : null}

        <section aria-label="KYC images">
          <h3 className="mb-2 text-sm font-semibold text-ink">KYC images</h3>
          <Documents agent={agent} />
          <p className="ui-help mt-2">Check that the NID number and name match the card, and that the selfie is the same person.</p>
        </section>

        <section aria-label="History">
          <h3 className="mb-2 text-sm font-semibold text-ink">History</h3>
          <History agentId={agent.id} refreshToken={refreshToken} />
        </section>
      </div>
    </Dialog>
  )
}

export default FieldAgentDetailDialog
