'use client'

import React, { useCallback, useEffect, useId, useMemo, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { FiAlertTriangle, FiClock, FiRefreshCw, FiSend, FiUsers } from 'react-icons/fi'
import locationBundle from '../../../thetolet_locations_bundle.json'
import {
  FIELD_AGENT_LEADS_DOMAIN,
  FIELD_AGENT_LEAD_CANDIDATES_DOMAIN,
  createFieldAgentLead,
  getFieldAgentLeadCounts,
  listFieldAgentLeadCandidates,
  listFieldAgentLeads,
  listFieldAgents,
  updateFieldAgentLead,
} from '../../../services/admin/fieldAgents'
import {
  formatArea,
  formatBudget,
  formatMinutes,
  formatTaka,
  getLeadAdminActions,
  getLeadStatusMeta,
  guessPlace,
  isWaitingOverdue,
  leadDeadlineState,
} from '../../../lib/fieldAgents'
import { useShellHeader } from '../../panel/PanelShellContext'
import { useAdminList } from '../hooks/useAdminList'
import { useAdminMutation } from '../hooks/useAdminMutation'
import { useSectionCounts } from '../hooks/useSectionCounts'
import NotSetUpNotice from '../NotSetUpNotice'
import Badge from '../../ui/Badge'
import Button from '../../ui/Button'
import DataTable from '../../ui/DataTable'
import Dialog from '../../ui/Dialog'
import EmptyState from '../../ui/EmptyState'
import FilterBar from '../../ui/FilterBar'
import FormDialog from '../../ui/FormDialog'
import InlineAlert from '../../ui/InlineAlert'
import KeyValueList from '../../ui/KeyValueList'
import Pagination from '../../ui/Pagination'
import ReasonDialog from '../../ui/ReasonDialog'
import Tabs from '../../ui/Tabs'

const DIVISIONS = locationBundle.divisions || []

const formatDateTime = (value) =>
  value ? new Date(value).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '—'

const NEEDS_PLACE = 'needs-place'
const WITH_AGENT = 'claimed,options_sent'
// Counts sit on the tabs (design system: no row of number cards above a queue).
const buildTabs = (counts) => [
  { key: NEEDS_PLACE, label: 'Needs a place', count: counts?.needs_place, attention: true },
  { key: 'open', label: 'In the pool', count: counts?.open },
  { key: WITH_AGENT, label: 'With an agent', count: counts?.in_progress },
  { key: 'completed', label: 'Completed', count: counts?.completed },
  { key: 'cancelled', label: 'Cancelled' },
  { key: 'all', label: 'All' },
]
const TAB_KEYS = [NEEDS_PLACE, 'open', WITH_AGENT, 'completed', 'cancelled', 'all']

/**
 * How the agent stands against the time to send options: a gold flag when an hour or
 * less is left, a red one once it has passed. Red is only ever a missed deadline.
 */
const DeadlineFlag = ({ respondBy }) => {
  const { state, minutes } = leadDeadlineState(respondBy)
  if (state === 'none') return null
  if (state === 'missed') {
    return (
      <span className="ui-flag-red whitespace-nowrap">
        <FiAlertTriangle aria-hidden="true" />
        Options deadline missed
      </span>
    )
  }
  if (state === 'soon') {
    return (
      <span className="ui-flag-gold whitespace-nowrap">
        <FiClock aria-hidden="true" />
        {formatMinutes(minutes)} to send options
      </span>
    )
  }
  return <span className="whitespace-nowrap text-caption tabular-nums text-muted">{formatMinutes(minutes)} to send options</span>
}

const OverdueFlag = ({ children }) => (
  <span className="ui-flag-red whitespace-nowrap">
    <FiAlertTriangle aria-hidden="true" />
    {children}
  </span>
)

const REASON_ACTIONS = {
  release: {
    decision: 'reject',
    title: (lead) => `Take order ${lead.order_no} off ${lead.agent_name}?`,
    description: 'The lead goes back to the pool for every agent in the district. This agent is not offered it again. No trust points are removed.',
    confirmLabel: 'Return to pool',
    success: 'Lead returned to the pool',
  },
  cancel: {
    decision: 'reject',
    title: (lead) => `Cancel the lead for order ${lead.order_no}?`,
    description: 'Agents no longer see it and nobody is paid. The customer order itself is not changed.',
    confirmLabel: 'Cancel lead',
    success: 'Lead cancelled',
  },
  complete: {
    decision: 'approve',
    title: (lead) => `Complete order ${lead.order_no} for ${lead.agent_name}?`,
    description: 'Use this when the customer confirmed the home but could not give a code. The house-finding fee is added to the agent\'s earnings.',
    confirmLabel: 'Complete and pay agent',
    success: 'Lead completed',
  },
  reopen: {
    decision: 'approve',
    title: (lead) => `Put order ${lead.order_no} back in the pool?`,
    description: 'Agents working in the district are offered the lead again.',
    confirmLabel: 'Reopen lead',
    success: 'Lead reopened',
  },
}

const ACTION_BUTTONS = {
  assign: { label: (lead) => (lead.agent_id ? 'Give to another agent' : 'Assign to an agent'), variant: 'primary' },
  release: { label: () => 'Return to pool', variant: 'secondary' },
  complete: { label: () => 'Complete by hand', variant: 'secondary' },
  cancel: { label: () => 'Cancel lead', variant: 'danger-outline' },
  reopen: { label: () => 'Reopen', variant: 'primary' },
}

const requirementItems = (row) => [
  { label: 'Customer', value: [row.customer_name, row.customer_phone || 'no phone'].filter(Boolean).join(' · ') },
  { label: 'Wants to live in', value: row.area || 'Not given' },
  { label: 'Budget', value: formatBudget(row.budget_min, row.budget_max) || 'Not given' },
  { label: 'Rooms', value: row.rooms ?? 'Not given' },
  { label: 'Tenant', value: row.tenant_type || 'Not given' },
  { label: 'Move-in', value: row.move_in_date || 'Not given' },
]

/** Choose the district and sub-district of a paid order; the guess comes from its area text. */
const PlaceDialog = ({ order, onClose, onConfirm, busy, error }) => {
  const id = useId()
  const [division, setDivision] = useState('')
  const [district, setDistrict] = useState('')
  const [upazila, setUpazila] = useState('')
  const [touched, setTouched] = useState(false)

  useEffect(() => {
    if (!order) return
    const guess = guessPlace(order.area, DIVISIONS)
    setDivision(guess?.division || '')
    setDistrict(guess?.district || '')
    setUpazila(guess?.upazila || '')
    setTouched(false)
  }, [order])

  const districts = useMemo(() => DIVISIONS.find((item) => item.id === division)?.districts || [], [division])
  const upazilas = useMemo(() => districts.find((item) => item.name === district)?.upazillas || [], [districts, district])

  return (
    <FormDialog
      open={Boolean(order)}
      onClose={onClose}
      title={order ? `Send order ${order.order_no} to field agents` : ''}
      description="Agents working in this place are texted and can claim the job. They see the requirements, and the customer's name and phone only after claiming."
      submitLabel="Send to agents"
      busy={busy}
      busyLabel="Sending…"
      error={error}
      onSubmit={() => {
        setTouched(true)
        if (!district) return
        onConfirm({ district, upazila })
      }}
    >
      {order ? <KeyValueList columns={2} items={requirementItems(order)} /> : null}
      {order && !order.customer_phone ? (
        <InlineAlert variant="warning">This customer has no phone number, so no confirmation code can be texted. You will have to complete the lead by hand.</InlineAlert>
      ) : null}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <div>
          <label htmlFor={`${id}-division`} className="ui-label">
            Division
          </label>
          <select
            id={`${id}-division`}
            className="ui-field"
            value={division}
            onChange={(event) => {
              setDivision(event.target.value)
              setDistrict('')
              setUpazila('')
            }}
          >
            <option value="">Choose…</option>
            {DIVISIONS.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor={`${id}-district`} className="ui-label">
            District<span className="ui-required" aria-hidden="true">*</span>
          </label>
          <select
            id={`${id}-district`}
            className="ui-field"
            value={district}
            disabled={!division}
            aria-invalid={touched && !district ? 'true' : undefined}
            onChange={(event) => {
              setDistrict(event.target.value)
              setUpazila('')
            }}
          >
            <option value="">Choose…</option>
            {districts.map((item) => (
              <option key={item.name} value={item.name}>
                {item.name}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor={`${id}-upazila`} className="ui-label">
            Upazila / Thana
          </label>
          <select id={`${id}-upazila`} className="ui-field" value={upazila} disabled={!district} onChange={(event) => setUpazila(event.target.value)}>
            <option value="">Anywhere in the district</option>
            {upazilas.map((item) => (
              <option key={item.name} value={item.name}>
                {item.name}
              </option>
            ))}
          </select>
        </div>
      </div>
      {touched && !district ? (
        <p className="ui-error" role="alert">
          Choose the district.
        </p>
      ) : (
        <p className="ui-help">With a sub-district, its own agents are offered the lead first; the rest of the district follows after the claim timeout.</p>
      )}
    </FormDialog>
  )
}

/** Pick an approved agent by name, code, phone or area. */
const AssignDialog = ({ lead, onClose, onConfirm, busy, error }) => {
  const searchId = useId()
  const [term, setTerm] = useState('')
  const [state, setState] = useState({ status: 'idle', rows: [] })

  useEffect(() => {
    if (!lead) return undefined
    setTerm(lead.upazila || lead.district || '')
    return undefined
  }, [lead])

  useEffect(() => {
    if (!lead) return undefined
    const controller = new AbortController()
    setState((current) => ({ ...current, status: 'loading' }))
    const timer = window.setTimeout(() => {
      void listFieldAgents({ page: 1, pageSize: 8, search: term.trim(), filters: { status: 'approved' }, sort: { column: 'trust_score', dir: 'desc' } }, { signal: controller.signal }).then(
        (result) => {
          if (controller.signal.aborted) return
          setState(result.error ? { status: 'error', rows: [] } : { status: 'ready', rows: result.data || [] })
        }
      )
    }, 250)
    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [lead, term])

  return (
    <Dialog
      open={Boolean(lead)}
      onClose={onClose}
      dismissible={!busy}
      title={lead ? `Assign order ${lead.order_no}` : ''}
      description="The agent is texted and has the usual response time to send the customer options. Any approved agent can be chosen, whatever their area."
    >
      <div className="space-y-3">
        {error ? <InlineAlert variant="danger">{error.message}</InlineAlert> : null}
        <div>
          <label htmlFor={searchId} className="ui-label">
            Find an agent
          </label>
          <input id={searchId} className="ui-field" type="search" value={term} placeholder="Name, agent code, phone or area" onChange={(event) => setTerm(event.target.value)} />
        </div>
        {state.status === 'error' ? (
          <InlineAlert variant="danger">Agents could not be loaded.</InlineAlert>
        ) : state.rows.length === 0 ? (
          <p className="text-sm text-muted" role="status">
            {state.status === 'loading' ? 'Searching…' : 'No approved agent matches. Clear the search to see all agents.'}
          </p>
        ) : (
          <ul className="divide-y divide-line rounded-[var(--radius-card)] border border-line">
            {state.rows.map((agent) => (
              <li key={agent.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                <div className="min-w-0">
                  <p className="font-medium text-ink">
                    {agent.full_name} <span className="font-mono text-caption text-muted">{agent.agent_code}</span>
                  </p>
                  <p className="text-caption text-muted">
                    Trust {agent.trust_score} · {(agent.areas || []).slice(0, 3).map((area) => formatArea(area)).join(' · ') || 'no areas'}
                  </p>
                </div>
                <Button size="sm" variant="primary" disabled={agent.id === lead?.agent_id} busy={busy} onClick={() => onConfirm(agent)}>
                  {agent.id === lead?.agent_id ? 'Has it now' : 'Assign'}
                </Button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Dialog>
  )
}

const LeadDialog = ({ lead, onClose, onAction }) => {
  if (!lead) return null
  const meta = getLeadStatusMeta(lead.status)
  const actions = getLeadAdminActions(lead.status)
  const deadline = lead.status === 'claimed' ? leadDeadlineState(lead.respond_by) : { state: 'none', minutes: null }

  return (
    <Dialog
      open
      onClose={onClose}
      size="lg"
      title={`Order ${lead.order_no}`}
      description={`${formatArea({ district: lead.district, upazila: lead.upazila })} · sent to agents ${formatDateTime(lead.created_at)} by ${lead.created_by_label}`}
      footer={
        actions.length ? (
          <div className="flex flex-wrap justify-end gap-2">
            {actions.map((action) => (
              <Button key={action} variant={ACTION_BUTTONS[action].variant} onClick={() => onAction(action, lead)}>
                {ACTION_BUTTONS[action].label(lead)}
              </Button>
            ))}
          </div>
        ) : null
      }
    >
      <div className="space-y-5">
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant={meta.variant}>{meta.label}</Badge>
          <Badge variant="neutral">Order is {String(lead.order_status || '').replaceAll('_', ' ').toLowerCase()}</Badge>
          {lead.excluded_count > 0 ? (
            <Badge variant="warning">
              {lead.excluded_count} agent{lead.excluded_count === 1 ? '' : 's'} already dropped it
            </Badge>
          ) : null}
        </div>

        <KeyValueList columns={2} items={requirementItems(lead)} />
        {lead.requirement_notes ? <p className="ui-note whitespace-pre-wrap text-sm">{lead.requirement_notes}</p> : null}

        <section aria-label="Agent">
          <h3 className="mb-2 text-sm font-semibold text-ink">Agent</h3>
          {lead.agent_id ? (
            <KeyValueList
              columns={2}
              items={[
                { label: 'Agent', value: `${lead.agent_name} (${lead.agent_code}) · ${lead.agent_phone}` },
                { label: 'Trust score', value: lead.agent_trust_score },
                { label: 'Claimed', value: formatDateTime(lead.claimed_at) },
                {
                  label: 'Options',
                  value: lead.options_sent_at
                    ? `Sent ${formatDateTime(lead.options_sent_at)}`
                    : deadline.state === 'missed'
                      ? 'Not sent · deadline missed (the lead returns to the pool when leads are next loaded)'
                      : deadline.state === 'none'
                        ? 'Not sent'
                        : `Not sent · ${formatMinutes(deadline.minutes)} left`,
                },
                { label: 'Customer code', value: lead.code_sends ? `Texted ${lead.code_sends} time${lead.code_sends === 1 ? '' : 's'}, last ${formatDateTime(lead.code_sent_at)}` : 'Not requested' },
                ...(lead.status === 'completed'
                  ? [{ label: 'Completed', value: `${formatDateTime(lead.completed_at)} · ${lead.completed_by_label} · agent earned ${formatTaka(lead.fee_bdt)}` }]
                  : []),
              ]}
            />
          ) : (
            <p className="text-sm text-muted">
              {lead.status === 'open'
                ? `Nobody has claimed it yet. From ${formatDateTime(lead.district_wide_at)} it is offered to every agent in the district, not only its own sub-district.`
                : 'No agent.'}
            </p>
          )}
          {lead.options_note ? <p className="ui-note mt-2 whitespace-pre-wrap text-sm">Options the agent offered: {lead.options_note}</p> : null}
          {lead.status === 'cancelled' && lead.cancel_reason ? <p className="ui-note mt-2 text-sm">Cancelled: {lead.cancel_reason}</p> : null}
        </section>
      </div>
    </Dialog>
  )
}

/**
 * Leads: paid house-search orders offered to field agents (prd-field-agents.md,
 * sections 4.3 and 7). A paid order whose area names a place agents work in
 * becomes a lead by itself; the rest wait under "Needs a place".
 */
const AdminFieldAgentLeadsSection = () => {
  const leads = useAdminList({
    domain: FIELD_AGENT_LEADS_DOMAIN,
    fetcher: listFieldAgentLeads,
    initialFilters: { status: 'open' },
    initialSort: { column: 'updated_at', dir: 'desc' },
  })
  // Its own cache domain: the two lists must never share a snapshot.
  const candidates = useAdminList({
    domain: FIELD_AGENT_LEAD_CANDIDATES_DOMAIN,
    fetcher: listFieldAgentLeadCandidates,
    initialSort: { column: 'payment_verified_at', dir: 'asc' },
  })
  // The open tab lives in the address (?queue=), so a refresh or Back keeps it.
  const [searchParams, setSearchParams] = useSearchParams()
  const queueParam = searchParams.get('queue')
  const tab = TAB_KEYS.includes(queueParam) ? queueParam : NEEDS_PLACE
  const [placeTarget, setPlaceTarget] = useState(null)
  const [detailId, setDetailId] = useState(null)
  const [detached, setDetached] = useState(null)
  // { action, lead } for the open assign / reason dialog.
  const [pending, setPending] = useState(null)
  const [refreshToken, setRefreshToken] = useState(0)

  const showCandidates = tab === NEEDS_PLACE
  const list = showCandidates ? candidates : leads

  const pickTab = useCallback(
    (key) => {
      const next = new URLSearchParams(searchParams.toString())
      next.set('queue', key)
      setSearchParams(next, { replace: true })
    },
    [searchParams, setSearchParams]
  )

  // The leads list follows the tab; "Needs a place" reads a different list and leaves it alone.
  const leadStatus = tab === NEEDS_PLACE ? null : tab === 'all' ? '' : tab
  const setLeadFilter = leads.setFilter
  const currentLeadStatus = leads.filters.status
  useEffect(() => {
    if (leadStatus !== null && currentLeadStatus !== leadStatus) setLeadFilter('status', leadStatus)
  }, [leadStatus, currentLeadStatus, setLeadFilter])

  const counts = useSectionCounts(getFieldAgentLeadCounts, { domains: [FIELD_AGENT_LEADS_DOMAIN], refreshToken })
  const tabs = useMemo(() => buildTabs(counts.data), [counts.data])

  const refreshAll = useCallback(() => {
    void leads.refresh()
    void candidates.refresh()
    setRefreshToken((token) => token + 1)
  }, [leads, candidates])

  const listed = useMemo(() => (detailId ? leads.items.find((row) => row.id === detailId) || null : null), [detailId, leads.items])
  const detail = listed || (detached && detached.id === detailId ? detached : null)

  const placeMutation = useAdminMutation((orderId, place) => createFieldAgentLead(orderId, place), {
    successMessage: 'Sent to field agents',
    errorMessage: 'The order could not be sent to agents',
    invalidate: [FIELD_AGENT_LEADS_DOMAIN],
    onSuccess: () => {
      setPlaceTarget(null)
      refreshAll()
    },
  })

  const leadMutation = useAdminMutation((leadId, payload) => updateFieldAgentLead(leadId, payload), {
    successMessage: (_result, _id, payload) => (payload.action === 'assign' ? 'Lead assigned' : REASON_ACTIONS[payload.action]?.success || 'Saved'),
    errorMessage: 'The lead could not be updated',
    invalidate: [FIELD_AGENT_LEADS_DOMAIN],
    onSuccess: (result) => {
      setPending(null)
      if (result.data?.id) setDetached(result.data)
      refreshAll()
    },
  })

  const headerActions = useMemo(
    () => (
      <Button variant="secondary" icon={<FiRefreshCw />} onClick={refreshAll} busy={list.isRefreshing} busyLabel="Refreshing…">
        Refresh
      </Button>
    ),
    [list.isRefreshing, refreshAll]
  )
  useShellHeader({ actions: headerActions })

  const orderColumn = useMemo(
    () => ({
      key: 'order',
      header: 'Order',
      render: (row) => (
        <div className="min-w-0">
          <p className="whitespace-nowrap font-mono text-sm font-semibold text-ink">{row.order_no}</p>
          <p className="text-sm text-ink">{row.customer_name}</p>
          <p className="whitespace-nowrap text-caption tabular-nums text-muted">{row.customer_phone || 'No phone'}</p>
        </div>
      ),
    }),
    []
  )
  const wantsColumn = useMemo(
    () => ({
      key: 'wants',
      header: 'Looking for',
      render: (row) => (
        <div className="min-w-0 max-w-[16rem]">
          <p className="truncate text-sm text-ink" title={row.area || ''}>
            {row.area || 'Area not given'}
          </p>
          <p className="text-caption text-muted">
            {[formatBudget(row.budget_min, row.budget_max), row.rooms ? `${row.rooms} rooms` : null, row.tenant_type].filter(Boolean).join(' · ') || 'No details'}
          </p>
        </div>
      ),
    }),
    []
  )

  const candidateColumns = useMemo(
    () => [
      orderColumn,
      wantsColumn,
      {
        key: 'payment_verified_at',
        header: 'Paid',
        sortable: true,
        render: (row) => (
          <div className="flex flex-col items-start gap-1">
            <span className="whitespace-nowrap text-sm tabular-nums text-ink">{formatDateTime(row.payment_verified_at)}</span>
            {isWaitingOverdue(row.payment_verified_at) ? <OverdueFlag>Paid over 24h ago</OverdueFlag> : null}
          </div>
        ),
      },
    ],
    [orderColumn, wantsColumn]
  )

  const leadColumns = useMemo(
    () => [
      orderColumn,
      wantsColumn,
      {
        key: 'place',
        header: 'Place',
        hideBelow: 'lg',
        render: (row) => <span className="text-sm text-ink">{formatArea({ district: row.district, upazila: row.upazila })}</span>,
      },
      {
        key: 'status',
        header: 'Status',
        sortable: true,
        render: (row) => {
          const meta = getLeadStatusMeta(row.status)
          return (
            <div className="flex flex-col items-start gap-1">
              <Badge variant={meta.variant}>{meta.label}</Badge>
              {row.agent_name ? <span className="text-caption text-muted">{row.agent_name}</span> : null}
              {row.status === 'claimed' ? <DeadlineFlag respondBy={row.respond_by} /> : null}
              {row.status === 'open' && isWaitingOverdue(row.opened_at) ? <OverdueFlag>Unclaimed over 24h</OverdueFlag> : null}
            </div>
          )
        },
      },
      {
        key: 'updated_at',
        header: 'Updated',
        sortable: true,
        hideBelow: 'lg',
        hideOnCard: true,
        render: (row) => <span className="whitespace-nowrap text-sm text-ink">{formatDateTime(row.updated_at)}</span>,
      },
    ],
    [orderColumn, wantsColumn]
  )

  const missingSchema = list.error?.code === 'MISSING_TABLE' || list.error?.code === 'MISSING_COLUMN'
  const reasonAction = pending && pending.action !== 'assign' ? REASON_ACTIONS[pending.action] : null

  return (
    <div className="space-y-4">
      <Tabs tabs={tabs} value={tab} onChange={pickTab} ariaLabel="Lead status" />

      <FilterBar
        search={{ value: list.search, onChange: list.setSearch, label: 'Search leads', placeholder: showCandidates ? 'Order number, customer, phone, area…' : 'Order number, customer, phone, area, agent…' }}
        filters={[]}
        resultCount={list.status === 'loading' ? null : list.totalCount}
        resultLabel={showCandidates ? 'orders' : 'leads'}
      />

      {missingSchema ? (
        <NotSetUpNotice what="Agent leads" migration="supabase/migrations/20261212090000_field_agent_leads.sql" />
      ) : (
        <>
          <DataTable
            key={showCandidates ? 'candidates' : 'leads'}
            caption={showCandidates ? 'Paid orders not yet sent to agents' : 'Leads'}
            columns={showCandidates ? candidateColumns : leadColumns}
            rows={list.items}
            loading={list.isLoading}
            error={list.status === 'error' || list.status === 'permission-denied' ? list.error : null}
            onRetry={list.retry}
            empty={
              list.search ? (
                <EmptyState title="Nothing matches" description="Try clearing the search." />
              ) : showCandidates ? (
                <EmptyState icon={<FiUsers />} title="Every paid order is with the agents" description="A paid order appears here when its area did not match a place where approved agents work. Choose the place and it is offered to them." />
              ) : (
                <EmptyState icon={<FiUsers />} title="No leads here" description="Try another tab." />
              )
            }
            rowActions={(row) =>
              showCandidates ? (
                <Button size="sm" variant="primary" icon={<FiSend />} onClick={() => setPlaceTarget(row)} aria-label={`Send order ${row.order_no} to agents`}>
                  Send to agents
                </Button>
              ) : (
                <Button size="sm" variant="secondary" onClick={() => setDetailId(row.id)} aria-label={`Open lead for order ${row.order_no}`}>
                  Open
                </Button>
              )
            }
            sort={{ key: list.sort.column, direction: list.sort.dir }}
            onSortChange={(next) => list.setSort({ column: next.key, dir: next.direction })}
            getRowLabel={(row) => `order ${row.order_no}`}
          />
          <Pagination page={list.page} pageSize={list.pageSize} total={list.totalCount} onPageChange={list.setPage} onPageSizeChange={list.setPageSize} />
        </>
      )}

      <PlaceDialog
        order={placeTarget}
        onClose={() => setPlaceTarget(null)}
        onConfirm={(place) => void placeMutation.run(placeTarget.id, place)}
        busy={placeMutation.busy}
        error={placeMutation.error}
      />

      <LeadDialog
        lead={pending ? null : detail}
        onClose={() => {
          setDetailId(null)
          setDetached(null)
        }}
        onAction={(action, lead) => setPending({ action, lead })}
      />

      <AssignDialog
        lead={pending?.action === 'assign' ? pending.lead : null}
        onClose={() => setPending(null)}
        onConfirm={(agent) => void leadMutation.run(pending.lead.id, { action: 'assign', agentId: agent.id })}
        busy={leadMutation.busy}
        error={leadMutation.error}
      />

      <ReasonDialog
        open={Boolean(reasonAction)}
        onClose={() => setPending(null)}
        onConfirm={({ reason }) => void leadMutation.run(pending.lead.id, { action: pending.action, reason })}
        decision={reasonAction?.decision || 'reject'}
        title={reasonAction ? reasonAction.title(pending.lead) : ''}
        description={reasonAction?.description || null}
        subject={pending && reasonAction ? `${pending.lead.customer_name} · ${pending.lead.area || formatArea({ district: pending.lead.district, upazila: pending.lead.upazila })}` : null}
        reasonRequired
        reasonHelp="Kept in the audit log."
        showNote={false}
        confirmLabel={reasonAction?.confirmLabel}
        busy={leadMutation.busy}
        error={leadMutation.error}
      />
    </div>
  )
}

export default AdminFieldAgentLeadsSection
