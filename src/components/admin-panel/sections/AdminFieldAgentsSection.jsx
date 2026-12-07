'use client'

import React, { useCallback, useEffect, useId, useMemo, useState } from 'react'
import { FiAlertTriangle } from 'react-icons/fi'
import { FiRefreshCw, FiSliders, FiUsers } from 'react-icons/fi'
import {
  FIELD_AGENTS_DOMAIN,
  addFieldAgentStrike,
  getFieldAgentCounts,
  listFieldAgents,
  reviewFieldAgent,
  setFieldAgentFreeze,
  setFieldAgentStatus,
} from '../../../services/admin/fieldAgents'
import { FIELD_AGENT_STRIKE_LIMIT, formatArea, getFieldAgentStatusMeta, getTrustBand, isWaitingOverdue } from '../../../lib/fieldAgents'
import { PERMISSIONS } from '../../../lib/adminPermissions'
import { useAdminPermissions } from '../../../contexts/AdminAccessContext'
import { useShellHeader } from '../../panel/PanelShellContext'
import { useAdminList } from '../hooks/useAdminList'
import { useAdminMutation } from '../hooks/useAdminMutation'
import { useDeferredApproval } from '../hooks/useDeferredApproval'
import { useSectionCounts } from '../hooks/useSectionCounts'
import NotSetUpNotice from '../NotSetUpNotice'
import FieldAgentDetailDialog from '../field-agents/FieldAgentDetailDialog'
import FieldAgentSettingsDialog from '../field-agents/FieldAgentSettingsDialog'
import Badge from '../../ui/Badge'
import Button from '../../ui/Button'
import DataTable from '../../ui/DataTable'
import EmptyState from '../../ui/EmptyState'
import FilterBar from '../../ui/FilterBar'
import FormDialog from '../../ui/FormDialog'
import Pagination from '../../ui/Pagination'
import ReasonDialog from '../../ui/ReasonDialog'
import Tabs from '../../ui/Tabs'

const formatDate = (value) => (value ? new Date(value).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '—')

// Counts sit on the tabs (design system: no row of number cards above a queue).
const buildTabs = (counts) => [
  { key: 'pending', label: 'To review', count: counts?.pending, attention: true },
  { key: 'approved', label: 'Approved', count: counts?.approved },
  { key: 'suspended', label: 'Suspended', count: counts?.suspended },
  { key: 'rejected', label: 'Rejected', count: counts?.rejected },
  { key: 'banned', label: 'Banned', count: counts?.banned },
  { key: '', label: 'All' },
]

const APPROVAL_COPY = {
  effect: (seconds) => `The agent is approved and texted in ${seconds} seconds unless you undo.`,
  undone: 'The application is still waiting for review.',
  failed: (label) => `${label} was not approved`,
}

const EMPTY_FILTERS = { status: 'pending', frozen: false }

// Reason dialogs. `action` is what the mutation receives; the texts say what the agent will notice.
const REASON_ACTIONS = {
  reject: {
    decision: 'reject',
    title: (agent) => `Reject ${agent.full_name}'s application?`,
    description: 'The agent sees this reason in the portal and can correct the application and send it again.',
    reasonHelp: 'Shown to the agent. Say exactly what to fix, for example "NID photo is blurred".',
    confirmLabel: 'Reject application',
    success: 'Application rejected',
  },
  strike: {
    decision: 'reject',
    title: (agent) => `Give ${agent.full_name} a strike?`,
    description: (agent) =>
      agent.strikes + 1 >= FIELD_AGENT_STRIKE_LIMIT
        ? `This is strike ${agent.strikes + 1} of ${FIELD_AGENT_STRIKE_LIMIT}: the agent will be suspended and the balance frozen until an admin reinstates them.`
        : `This will be strike ${agent.strikes + 1} of ${FIELD_AGENT_STRIKE_LIMIT}. The third strike suspends the agent and freezes the balance.`,
    reasonHelp: 'Kept in the agent history and the audit log.',
    confirmLabel: 'Add strike',
    success: 'Strike added',
  },
  ban: {
    decision: 'reject',
    title: (agent) => `Ban ${agent.full_name}?`,
    description: 'The agent can no longer use the portal and the balance is frozen. Use this for proven fraud; for anything else, suspend instead.',
    reasonHelp: 'Kept in the agent history and the audit log.',
    confirmLabel: 'Ban agent',
    success: 'Agent banned',
  },
  freeze: {
    decision: 'reject',
    title: (agent) => `Freeze ${agent.full_name}'s balance?`,
    description: 'The agent can keep working, but no payout is made until the balance is released.',
    reasonHelp: 'Kept in the agent history and the audit log.',
    confirmLabel: 'Freeze balance',
    success: 'Balance frozen',
  },
  unfreeze: {
    decision: 'approve',
    title: (agent) => `Release ${agent.full_name}'s balance?`,
    description: 'Payouts to this agent can be made again.',
    reasonHelp: 'Kept in the agent history and the audit log.',
    confirmLabel: 'Release balance',
    success: 'Balance released',
  },
}

/** Suspend: a reason plus an optional number of days. */
const SuspendDialog = ({ agent, onClose, onConfirm, busy, error }) => {
  const reasonId = useId()
  const daysId = useId()
  const [reason, setReason] = useState('')
  const [days, setDays] = useState('7')
  const [touched, setTouched] = useState(false)

  useEffect(() => {
    if (agent) {
      setReason('')
      setDays('7')
      setTouched(false)
    }
  }, [agent])

  const trimmed = reason.trim()
  const dayCount = days === '' ? null : Number(days)
  const daysInvalid = dayCount !== null && (!Number.isInteger(dayCount) || dayCount < 1 || dayCount > 365)
  const reasonInvalid = trimmed.length < 5

  return (
    <FormDialog
      open={Boolean(agent)}
      onClose={onClose}
      title={agent ? `Suspend ${agent.full_name}?` : ''}
      description="A suspended agent cannot submit listings or take leads. Earnings already recorded stay in the ledger."
      submitLabel="Suspend agent"
      submitVariant="danger"
      busy={busy}
      busyLabel="Working…"
      error={error}
      onSubmit={() => {
        setTouched(true)
        if (reasonInvalid || daysInvalid) return
        onConfirm({ reason: trimmed, days: dayCount })
      }}
    >
      <div>
        <label htmlFor={daysId} className="ui-label">
          Days
        </label>
        <input
          id={daysId}
          className="ui-field"
          type="number"
          inputMode="numeric"
          min={1}
          max={365}
          value={days}
          aria-invalid={touched && daysInvalid ? 'true' : undefined}
          aria-describedby={`${daysId}-help`}
          onChange={(event) => setDays(event.target.value)}
        />
        <p id={`${daysId}-help`} className={touched && daysInvalid ? 'ui-error' : 'ui-help'}>
          1 to 365. The suspension ends by itself after this many days. Leave empty to suspend until an admin reinstates.
        </p>
      </div>
      <div>
        <label htmlFor={reasonId} className="ui-label">
          Reason<span className="ui-required" aria-hidden="true">*</span>
        </label>
        <textarea
          id={reasonId}
          className="ui-field"
          rows={3}
          required
          value={reason}
          aria-invalid={touched && reasonInvalid ? 'true' : undefined}
          onChange={(event) => setReason(event.target.value)}
          onBlur={() => setTouched(true)}
        />
        {touched && reasonInvalid ? (
          <p className="ui-error" role="alert">
            Please give a reason of at least 5 characters.
          </p>
        ) : (
          <p className="ui-help">The agent sees this reason in the portal.</p>
        )}
      </div>
    </FormDialog>
  )
}

/** Reinstate: a reason plus the choice to clear strikes. */
const ReinstateDialog = ({ agent, onClose, onConfirm, busy, error }) => {
  const reasonId = useId()
  const [reason, setReason] = useState('')
  const [clearStrikes, setClearStrikes] = useState(false)
  const [touched, setTouched] = useState(false)

  useEffect(() => {
    if (agent) {
      setReason('')
      setClearStrikes(false)
      setTouched(false)
    }
  }, [agent])

  const trimmed = reason.trim()
  const reasonInvalid = trimmed.length < 5

  return (
    <FormDialog
      open={Boolean(agent)}
      onClose={onClose}
      title={agent ? `Reinstate ${agent.full_name}?` : ''}
      description={
        agent?.balance_frozen
          ? 'The agent can work again. The balance stays frozen until you release it separately.'
          : 'The agent can work again straight away.'
      }
      submitLabel="Reinstate agent"
      busy={busy}
      busyLabel="Working…"
      error={error}
      onSubmit={() => {
        setTouched(true)
        if (reasonInvalid) return
        onConfirm({ reason: trimmed, clearStrikes })
      }}
    >
      <div>
        <label htmlFor={reasonId} className="ui-label">
          Reason<span className="ui-required" aria-hidden="true">*</span>
        </label>
        <textarea
          id={reasonId}
          className="ui-field"
          rows={3}
          required
          value={reason}
          aria-invalid={touched && reasonInvalid ? 'true' : undefined}
          onChange={(event) => setReason(event.target.value)}
          onBlur={() => setTouched(true)}
        />
        {touched && reasonInvalid ? (
          <p className="ui-error" role="alert">
            Please give a reason of at least 5 characters.
          </p>
        ) : (
          <p className="ui-help">Kept in the agent history and the audit log.</p>
        )}
      </div>
      {agent?.strikes > 0 ? (
        <label className="flex items-start gap-2 text-sm text-ink">
          <input type="checkbox" className="mt-1" checked={clearStrikes} onChange={(event) => setClearStrikes(event.target.checked)} />
          <span>
            Clear the {agent.strikes} strike{agent.strikes === 1 ? '' : 's'}. If you leave them, the next strike
            {agent.strikes + 1 >= FIELD_AGENT_STRIKE_LIMIT ? ' suspends the agent again.' : ' counts on top of them.'}
          </span>
        </label>
      ) : null}
    </FormDialog>
  )
}

/**
 * Field agents: the KYC review queue and control of approved agents
 * (prd-field-agents.md, section 4.1). Agents apply at /agent; this section
 * never creates one.
 */
const AdminFieldAgentsSection = () => {
  const { hasPermission } = useAdminPermissions()
  const canManage = hasPermission(PERMISSIONS.AGENTS_MANAGE)
  const canEditSettings = hasPermission(PERMISSIONS.SETTINGS_MANAGE)
  const list = useAdminList({
    domain: FIELD_AGENTS_DOMAIN,
    fetcher: listFieldAgents,
    initialFilters: EMPTY_FILTERS,
    initialSort: { column: 'submitted_at', dir: 'desc' },
  })

  const [detailId, setDetailId] = useState(null)
  // { kind, agent } for the open reason / suspend / reinstate dialog.
  const [pending, setPending] = useState(null)
  const [refreshToken, setRefreshToken] = useState(0)
  const [settingsOpen, setSettingsOpen] = useState(false)

  // The detail dialog always shows the freshest row from the list.
  const listed = useMemo(() => (detailId ? list.items.find((row) => row.id === detailId) || null : null), [detailId, list.items])
  // After an action the agent may leave the current tab; keep showing the row the server returned.
  const [detached, setDetached] = useState(null)
  const detail = listed || (detached && detached.id === detailId ? detached : null)

  const refreshAll = useCallback(() => {
    void list.refresh()
    setRefreshToken((token) => token + 1)
  }, [list])

  const counts = useSectionCounts(getFieldAgentCounts, { domains: [FIELD_AGENTS_DOMAIN], refreshToken })
  const tabs = useMemo(() => buildTabs(counts.data), [counts.data])

  // Approving waits five seconds behind an Undo, like listing approval: an approval texts
  // the agent and opens the portal to them, so a slip of the finger should be recoverable.
  const approval = useDeferredApproval({
    commit: useCallback(
      async (ids) => {
        const result = await reviewFieldAgent(ids[0], { approve: true })
        refreshAll()
        return result
      },
      [refreshAll]
    ),
    labelOf: (agent) => agent?.full_name,
    copy: APPROVAL_COPY,
  })

  const mutation = useAdminMutation(
    (agentId, kind, payload = {}) => {
      switch (kind) {
        case 'reject':
          return reviewFieldAgent(agentId, { approve: false, reason: payload.reason })
        case 'strike':
          return addFieldAgentStrike(agentId, payload.reason)
        case 'freeze':
          return setFieldAgentFreeze(agentId, { frozen: true, reason: payload.reason })
        case 'unfreeze':
          return setFieldAgentFreeze(agentId, { frozen: false, reason: payload.reason })
        case 'suspend':
          return setFieldAgentStatus(agentId, { action: 'suspend', reason: payload.reason, days: payload.days })
        case 'reinstate':
          return setFieldAgentStatus(agentId, { action: 'reinstate', reason: payload.reason, clearStrikes: payload.clearStrikes })
        case 'ban':
          return setFieldAgentStatus(agentId, { action: 'ban', reason: payload.reason })
        default:
          return Promise.resolve({ data: null, error: { code: 'UNKNOWN', message: 'Unknown action.', retryable: false, permissionDenied: false }, auditId: null })
      }
    },
    {
      successMessage: (_result, _id, kind) =>
        kind === 'suspend' ? 'Agent suspended' : kind === 'reinstate' ? 'Agent reinstated' : REASON_ACTIONS[kind]?.success || 'Saved',
      errorMessage: 'The change could not be saved',
      invalidate: [FIELD_AGENTS_DOMAIN],
      onSuccess: (result) => {
        setPending(null)
        if (result.data?.id) setDetached(result.data)
        refreshAll()
      },
    }
  )

  const handleAction = useCallback(
    (kind, agent) => {
      if (kind === 'approve') {
        setDetailId(null)
        setDetached(null)
        approval.approve(agent)
        return
      }
      setPending({ kind, agent })
    },
    [approval]
  )

  const headerActions = useMemo(
    () => (
      <>
        <Button variant="secondary" icon={<FiRefreshCw />} onClick={refreshAll} busy={list.isRefreshing} busyLabel="Refreshing…">
          Refresh
        </Button>
        <Button variant="secondary" icon={<FiSliders />} onClick={() => setSettingsOpen(true)}>
          Commission settings
        </Button>
      </>
    ),
    [list.isRefreshing, refreshAll]
  )
  useShellHeader({ actions: headerActions })

  const columns = useMemo(
    () => [
      {
        key: 'full_name',
        header: 'Agent',
        sortable: true,
        render: (agent) => (
          <div className="min-w-0">
            <button type="button" className="text-left font-semibold text-brand hover:underline" onClick={() => setDetailId(agent.id)}>
              {agent.full_name}
            </button>
            <p className="whitespace-nowrap text-caption tabular-nums text-muted">
              {agent.phone} · <span className="font-mono">{agent.agent_code}</span>
            </p>
          </div>
        ),
      },
      {
        key: 'areas',
        header: 'Working areas',
        hideBelow: 'lg',
        render: (agent) => {
          const areas = Array.isArray(agent.areas) ? agent.areas : []
          if (!areas.length) return <span className="text-caption text-muted">None</span>
          const shown = areas.slice(0, 2).map((area) => formatArea(area)).join(' · ')
          return (
            <span className="text-sm text-ink" title={areas.map((area) => formatArea(area)).join('\n')}>
              {shown}
              {areas.length > 2 ? ` +${areas.length - 2} more` : ''}
            </span>
          )
        },
      },
      {
        key: 'trust_score',
        header: 'Trust',
        sortable: true,
        align: 'right',
        render: (agent) => (
          <div className="flex flex-col items-end gap-1">
            <span className="font-semibold tabular-nums text-ink">{agent.trust_score}</span>
            {agent.strikes > 0 ? (
              <Badge variant="danger">
                {agent.strikes} strike{agent.strikes === 1 ? '' : 's'}
              </Badge>
            ) : (
              <span className="text-caption text-muted">{getTrustBand(agent.trust_score).label}</span>
            )}
          </div>
        ),
      },
      {
        key: 'status',
        header: 'Status',
        sortable: true,
        render: (agent) => {
          const meta = getFieldAgentStatusMeta(agent.status)
          return (
            <div className="flex flex-col items-start gap-1">
              <Badge variant={meta.variant}>{meta.label}</Badge>
              {agent.status === 'pending' && isWaitingOverdue(agent.submitted_at) ? (
                <span className="ui-flag-red whitespace-nowrap">
                  <FiAlertTriangle aria-hidden="true" />
                  Waiting over 24h
                </span>
              ) : null}
              {agent.balance_frozen ? <Badge variant="danger">Balance frozen</Badge> : null}
              {agent.status === 'suspended' ? (
                <span className="text-caption text-muted">{agent.suspended_until ? `Until ${formatDate(agent.suspended_until)}` : 'Until reinstated'}</span>
              ) : null}
            </div>
          )
        },
      },
      {
        key: 'submitted_at',
        header: 'Applied',
        sortable: true,
        hideBelow: 'lg',
        render: (agent) => <span className="whitespace-nowrap text-sm text-ink">{formatDate(agent.submitted_at)}</span>,
      },
    ],
    []
  )

  // An application approved a moment ago stays out of sight while its Undo is open.
  const visibleRows = useMemo(() => list.items.filter((agent) => !approval.heldIds.has(agent.id)), [list.items, approval.heldIds])

  const { filters } = list
  const chips = []
  if (filters.frozen) chips.push({ key: 'frozen', label: 'Balance frozen', onRemove: () => list.setFilter('frozen', false) })

  const missingSchema = list.error?.code === 'MISSING_TABLE' || list.error?.code === 'MISSING_COLUMN'
  const filtered = Boolean(filters.frozen || list.search)
  const reasonAction = pending ? REASON_ACTIONS[pending.kind] : null
  const describe = (value, agent) => (typeof value === 'function' ? value(agent) : value)

  return (
    <div className="space-y-4">
      <Tabs tabs={tabs} value={filters.status ?? ''} onChange={(key) => list.setFilter('status', key)} ariaLabel="Agent status" />

      <FilterBar
        search={{ value: list.search, onChange: list.setSearch, label: 'Search agents', placeholder: 'Name, phone, agent code, NID, payout number, area…' }}
        filters={[
          {
            key: 'frozen',
            label: 'Balance',
            type: 'select',
            value: filters.frozen ? 'frozen' : '',
            onChange: (value) => list.setFilter('frozen', value === 'frozen'),
            options: [{ value: 'frozen', label: 'Frozen only' }],
            placeholder: 'Any balance state',
          },
        ]}
        chips={chips}
        onClearAll={() => {
          list.setSearch('')
          list.setFilter('frozen', false)
        }}
        resultCount={list.status === 'loading' ? null : list.totalCount}
        resultLabel="agents"
      />

      {missingSchema ? (
        <NotSetUpNotice what="Field agents" migration="supabase/migrations/20261210090000_field_agents.sql" />
      ) : (
        <>
          <DataTable
            caption="Field agents"
            columns={columns}
            rows={visibleRows}
            loading={list.isLoading}
            error={list.status === 'error' || list.status === 'permission-denied' ? list.error : null}
            onRetry={list.retry}
            empty={
              filtered ? (
                <EmptyState title="No agents match" description="Try clearing the search or the balance filter." />
              ) : filters.status === 'pending' ? (
                <EmptyState icon={<FiUsers />} title="No applications waiting" description="New agent applications from agents.newtolet.com appear here for KYC review." />
              ) : (
                <EmptyState icon={<FiUsers />} title="No agents here" description="Try another tab." />
              )
            }
            rowActions={(agent) => (
              <Button size="sm" variant={agent.status === 'pending' && canManage ? 'primary' : 'secondary'} onClick={() => setDetailId(agent.id)} aria-label={`Open agent ${agent.full_name}`}>
                {agent.status === 'pending' && canManage ? 'Review' : 'Open'}
              </Button>
            )}
            sort={{ key: list.sort.column, direction: list.sort.dir }}
            onSortChange={(next) => list.setSort({ column: next.key, dir: next.direction })}
            getRowLabel={(agent) => `agent ${agent.full_name}`}
          />
          <Pagination page={list.page} pageSize={list.pageSize} total={list.totalCount} onPageChange={list.setPage} onPageSizeChange={list.setPageSize} />
        </>
      )}

      <FieldAgentDetailDialog
        agent={pending ? null : detail}
        onClose={() => {
          setDetailId(null)
          setDetached(null)
        }}
        canManage={canManage}
        refreshToken={refreshToken}
        onAction={handleAction}
      />

      <ReasonDialog
        open={Boolean(reasonAction)}
        onClose={() => setPending(null)}
        onConfirm={({ reason }) => void mutation.run(pending.agent.id, pending.kind, { reason })}
        decision={reasonAction?.decision || 'reject'}
        title={reasonAction ? reasonAction.title(pending.agent) : ''}
        description={reasonAction ? describe(reasonAction.description, pending.agent) : null}
        subject={pending && reasonAction ? `${pending.agent.full_name} · ${pending.agent.phone} · ${pending.agent.agent_code}` : null}
        reasonRequired
        reasonHelp={reasonAction?.reasonHelp}
        showNote={false}
        confirmLabel={reasonAction?.confirmLabel}
        busy={mutation.busy}
        error={mutation.error}
      />

      <SuspendDialog
        agent={pending?.kind === 'suspend' ? pending.agent : null}
        onClose={() => setPending(null)}
        onConfirm={(payload) => void mutation.run(pending.agent.id, 'suspend', payload)}
        busy={mutation.busy}
        error={mutation.error}
      />

      <ReinstateDialog
        agent={pending?.kind === 'reinstate' ? pending.agent : null}
        onClose={() => setPending(null)}
        onConfirm={(payload) => void mutation.run(pending.agent.id, 'reinstate', payload)}
        busy={mutation.busy}
        error={mutation.error}
      />

      <FieldAgentSettingsDialog open={settingsOpen} onClose={() => setSettingsOpen(false)} canEdit={canEditSettings} />
    </div>
  )
}

export default AdminFieldAgentsSection
