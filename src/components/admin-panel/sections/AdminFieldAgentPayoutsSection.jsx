'use client'

import React, { useCallback, useEffect, useId, useMemo, useState } from 'react'
import { FiAlertTriangle, FiCheck, FiCopy, FiDollarSign, FiPlayCircle, FiRefreshCw, FiX } from 'react-icons/fi'
import {
  FIELD_AGENT_PAYOUTS_DOMAIN,
  getFieldAgentPayoutCounts,
  listFieldAgentPayouts,
  payFieldAgentPayout,
  rejectFieldAgentPayout,
  runFieldAgentWeeklyBatch,
} from '../../../services/admin/fieldAgents'
import {
  PAYOUT_METHODS,
  PAYOUT_SOURCE_LABELS,
  formatTaka,
  getPayoutMethodLabel,
  getPayoutStatusMeta,
  isWaitingOverdue,
  normalizeTrxId,
  payoutWeekThursday,
} from '../../../lib/fieldAgents'
import { PERMISSIONS } from '../../../lib/adminPermissions'
import { useAdminPermissions } from '../../../contexts/AdminAccessContext'
import { useShellHeader } from '../../panel/PanelShellContext'
import { useAdminList } from '../hooks/useAdminList'
import { useAdminMutation } from '../hooks/useAdminMutation'
import { useSectionCounts } from '../hooks/useSectionCounts'
import NotSetUpNotice from '../NotSetUpNotice'
import { useToast } from '../../ui/ToastProvider'
import Badge from '../../ui/Badge'
import Button from '../../ui/Button'
import ConfirmDialog from '../../ui/ConfirmDialog'
import DataTable from '../../ui/DataTable'
import EmptyState from '../../ui/EmptyState'
import FilterBar from '../../ui/FilterBar'
import FormDialog from '../../ui/FormDialog'
import InlineAlert from '../../ui/InlineAlert'
import Pagination from '../../ui/Pagination'
import ReasonDialog from '../../ui/ReasonDialog'
import TotalsStrip from '../../ui/TotalsStrip'
import Tabs from '../../ui/Tabs'

const formatDateTime = (value) =>
  value ? new Date(value).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '—'

const buildTabs = (counts) => [
  { key: 'requested', label: 'To pay', count: counts?.requested, attention: true },
  { key: 'paid', label: 'Paid' },
  { key: 'rejected', label: 'Rejected' },
  { key: '', label: 'All' },
]

const EMPTY_FILTERS = { status: 'requested', method: '' }

/** Record the TrxID of a transfer that has already been sent. */
const PayDialog = ({ payout, onClose, onConfirm, busy, error }) => {
  const id = useId()
  const toast = useToast()
  const [trx, setTrx] = useState('')
  const [touched, setTouched] = useState(false)

  useEffect(() => {
    if (payout) {
      setTrx('')
      setTouched(false)
    }
  }, [payout])

  const normalized = normalizeTrxId(trx)
  const copyNumber = async () => {
    try {
      await navigator.clipboard.writeText(payout.payout_number)
      toast.success('Number copied')
    } catch {
      toast.error('Could not copy', { description: 'Select the number and copy it by hand.' })
    }
  }

  return (
    <FormDialog
      open={Boolean(payout)}
      onClose={onClose}
      title={payout ? `Pay ${formatTaka(payout.amount_bdt)} to ${payout.agent_name}` : ''}
      description="Send the money first, then enter the TrxID from the bKash or Nagad confirmation. The payout is only marked paid with a TrxID."
      submitLabel="Mark as paid"
      busy={busy}
      busyLabel="Saving…"
      error={error}
      onSubmit={() => {
        setTouched(true)
        if (!normalized) return
        onConfirm(normalized)
      }}
    >
      {payout ? (
        <div className="rounded-[var(--radius-card)] border border-line bg-canvas p-3">
          <p className="text-caption font-medium text-muted">Send to</p>
          <div className="mt-1 flex flex-wrap items-center justify-between gap-2">
            <p className="text-lg font-bold tabular-nums text-ink">
              {getPayoutMethodLabel(payout.payout_method)} · {payout.payout_number}
            </p>
            <Button size="sm" variant="secondary" icon={<FiCopy />} onClick={() => void copyNumber()}>
              Copy number
            </Button>
          </div>
          <p className="mt-1 text-2xl font-bold tabular-nums text-ink">{formatTaka(payout.amount_bdt)}</p>
        </div>
      ) : null}
      <div>
        <label htmlFor={id} className="ui-label">
          TrxID<span className="ui-required" aria-hidden="true">*</span>
        </label>
        <input
          id={id}
          className="ui-field font-mono uppercase"
          type="text"
          autoComplete="off"
          autoCapitalize="characters"
          maxLength={48}
          value={trx}
          aria-invalid={touched && !normalized ? 'true' : undefined}
          aria-describedby={`${id}-help`}
          onChange={(event) => setTrx(event.target.value)}
          onBlur={() => setTouched(true)}
        />
        <p id={`${id}-help`} className={touched && !normalized ? 'ui-error' : 'ui-help'} role={touched && !normalized ? 'alert' : undefined}>
          {touched && !normalized ? 'Enter the TrxID: 6 to 40 letters and digits.' : 'The agent is texted the amount and this TrxID.'}
        </p>
      </div>
    </FormDialog>
  )
}

/**
 * Agent payouts (prd-field-agents.md, section 6). A payout is an agent's whole
 * Payable balance, created by the agent's own request or by the weekly batch.
 * Finance sends the money by bKash / Nagad and records the TrxID here.
 */
const AdminFieldAgentPayoutsSection = () => {
  const { hasPermission } = useAdminPermissions()
  const canPay = hasPermission(PERMISSIONS.AGENTS_PAYOUTS)
  const list = useAdminList({
    domain: FIELD_AGENT_PAYOUTS_DOMAIN,
    fetcher: listFieldAgentPayouts,
    initialFilters: EMPTY_FILTERS,
    initialSort: { column: 'requested_at', dir: 'asc' },
  })

  const [payTarget, setPayTarget] = useState(null)
  const [rejectTarget, setRejectTarget] = useState(null)
  const [batchOpen, setBatchOpen] = useState(false)
  const [refreshToken, setRefreshToken] = useState(0)

  const refreshAll = useCallback(() => {
    void list.refresh()
    setRefreshToken((token) => token + 1)
  }, [list])

  const counts = useSectionCounts(getFieldAgentPayoutCounts, { domains: [FIELD_AGENT_PAYOUTS_DOMAIN], refreshToken })
  const tabs = useMemo(() => buildTabs(counts.data), [counts.data])
  // The payout week runs Thursday to Wednesday. When this week has no batch yet, finance
  // is told and decides; nothing is created just by opening the page.
  const [thisWeek] = useState(() => payoutWeekThursday())
  const batchDue = Boolean(counts.data) && (!counts.data.last_weekly_batch || counts.data.last_weekly_batch < thisWeek)

  const payMutation = useAdminMutation((payoutId, trxId) => payFieldAgentPayout(payoutId, trxId), {
    successMessage: 'Payout marked as paid',
    errorMessage: 'The payout could not be marked as paid',
    invalidate: [FIELD_AGENT_PAYOUTS_DOMAIN],
    onSuccess: () => {
      setPayTarget(null)
      refreshAll()
    },
  })

  const rejectMutation = useAdminMutation((payoutId, reason) => rejectFieldAgentPayout(payoutId, reason), {
    successMessage: 'Payout rejected',
    errorMessage: 'The payout could not be rejected',
    invalidate: [FIELD_AGENT_PAYOUTS_DOMAIN],
    onSuccess: () => {
      setRejectTarget(null)
      refreshAll()
    },
  })

  const batchMutation = useAdminMutation(() => runFieldAgentWeeklyBatch({ force: true }), {
    successMessage: (result) => (result.data?.created ? `${result.data.created} payout${result.data.created === 1 ? '' : 's'} created` : 'Nobody is due a payout right now'),
    errorMessage: 'The batch could not be created',
    invalidate: [FIELD_AGENT_PAYOUTS_DOMAIN],
    onSuccess: () => {
      setBatchOpen(false)
      refreshAll()
    },
  })

  const headerActions = useMemo(
    () => (
      <>
        <Button variant="secondary" icon={<FiRefreshCw />} onClick={refreshAll} busy={list.isRefreshing} busyLabel="Refreshing…">
          Refresh
        </Button>
        {canPay ? (
          <Button variant="secondary" icon={<FiPlayCircle />} onClick={() => setBatchOpen(true)}>
            Create batch now
          </Button>
        ) : null}
      </>
    ),
    [canPay, list.isRefreshing, refreshAll]
  )
  useShellHeader({ actions: headerActions })

  const columns = useMemo(
    () => [
      {
        key: 'agent',
        header: 'Agent',
        render: (payout) => (
          <div className="min-w-0">
            <p className="font-semibold text-ink">{payout.agent_name}</p>
            <p className="whitespace-nowrap text-caption tabular-nums text-muted">
              {payout.agent_phone} · <span className="font-mono">{payout.agent_code}</span>
            </p>
            {payout.agent_balance_frozen ? <Badge variant="danger">Balance frozen</Badge> : null}
            {payout.status === 'requested' && isWaitingOverdue(payout.requested_at) ? (
              <span className="ui-flag-red mt-1 whitespace-nowrap">
                <FiAlertTriangle aria-hidden="true" />
                Waiting over 24h
              </span>
            ) : null}
            {payout.agent_status !== 'approved' ? <Badge variant="danger">Agent {payout.agent_status}</Badge> : null}
          </div>
        ),
      },
      {
        key: 'amount_bdt',
        header: 'Amount',
        sortable: true,
        align: 'right',
        render: (payout) => (
          <div>
            <span className="font-semibold tabular-nums text-ink">{formatTaka(payout.amount_bdt)}</span>
            <p className="whitespace-nowrap text-caption text-muted">
              {payout.entries} earning{payout.entries === 1 ? '' : 's'}
            </p>
          </div>
        ),
      },
      {
        key: 'send_to',
        header: 'Send to',
        render: (payout) => (
          <span className="whitespace-nowrap text-sm tabular-nums text-ink">
            {getPayoutMethodLabel(payout.payout_method)} · {payout.payout_number}
          </span>
        ),
      },
      {
        key: 'status',
        header: 'Status',
        sortable: true,
        render: (payout) => {
          const meta = getPayoutStatusMeta(payout.status)
          return (
            <div className="flex max-w-[14rem] flex-col items-start gap-1">
              <Badge variant={meta.variant}>{meta.label}</Badge>
              {payout.status === 'paid' ? (
                <span className="text-caption text-muted">
                  <span className="font-mono">{payout.trx_id}</span> · {formatDateTime(payout.paid_at)}
                </span>
              ) : payout.status === 'rejected' ? (
                <span className="text-caption text-muted" title={payout.reject_reason || ''}>
                  {payout.reject_reason}
                </span>
              ) : null}
            </div>
          )
        },
      },
      {
        key: 'requested_at',
        header: 'Requested',
        sortable: true,
        hideBelow: 'lg',
        hideOnCard: true,
        render: (payout) => (
          <div>
            <span className="whitespace-nowrap text-sm text-ink">{formatDateTime(payout.requested_at)}</span>
            <p className="text-caption text-muted">{PAYOUT_SOURCE_LABELS[payout.source] || payout.source}</p>
          </div>
        ),
      },
    ],
    []
  )

  const { filters } = list
  const missingSchema = list.error?.code === 'MISSING_TABLE' || list.error?.code === 'MISSING_COLUMN'

  return (
    <div className="space-y-4">
      {/* Money totals are reference figures: one quiet strip, ink on white (gold is for counts). */}
      <TotalsStrip
        ariaLabel="Payout totals"
        loading={counts.loading}
        error={counts.failed && !counts.data}
        cells={[
          { label: 'Waiting to be paid', value: counts.data ? formatTaka(counts.data.requested_bdt) : null, meta: counts.data ? `${counts.data.requested} payout${counts.data.requested === 1 ? '' : 's'}` : null },
          { label: 'Paid, last 7 days', value: counts.data ? formatTaka(counts.data.paid_7d_bdt) : null, meta: counts.data ? `${counts.data.paid_7d} payout${counts.data.paid_7d === 1 ? '' : 's'}` : null },
          { label: 'Paid in total', value: counts.data ? formatTaka(counts.data.paid_bdt) : null, meta: counts.data?.last_weekly_batch ? `Last batch: week of ${counts.data.last_weekly_batch}` : 'No weekly batch yet' },
        ]}
      />

      {canPay && batchDue ? (
        <InlineAlert variant="info" title={`No payout batch yet for the week of ${thisWeek}`} action={{ label: "Create this week's batch", onClick: () => setBatchOpen(true) }}>
          The batch gives every agent who is due a payout for their whole payable balance. Nothing is sent until you pay each one with a TrxID.
        </InlineAlert>
      ) : null}

      <Tabs tabs={tabs} value={filters.status ?? ''} onChange={(key) => list.setFilter('status', key)} ariaLabel="Payout status" />

      <FilterBar
        search={{ value: list.search, onChange: list.setSearch, label: 'Search payouts', placeholder: 'Agent name, code, phone, payout number or TrxID…' }}
        filters={[
          {
            key: 'method',
            label: 'Send by',
            type: 'select',
            value: filters.method || '',
            onChange: (value) => list.setFilter('method', value),
            options: PAYOUT_METHODS,
            placeholder: 'bKash and Nagad',
          },
        ]}
        chips={filters.method ? [{ key: 'method', label: `Send by: ${PAYOUT_METHODS.find((item) => item.value === filters.method)?.label}`, onRemove: () => list.setFilter('method', '') }] : []}
        onClearAll={() => {
          list.setSearch('')
          list.setFilter('method', '')
        }}
        resultCount={list.status === 'loading' ? null : list.totalCount}
        resultLabel="payouts"
      />

      {missingSchema ? (
        <NotSetUpNotice what="Agent payouts" migration="supabase/migrations/20261213090000_field_agent_payouts.sql" />
      ) : (
        <>
          <DataTable
            caption="Agent payouts"
            columns={columns}
            rows={list.items}
            loading={list.isLoading}
            error={list.status === 'error' || list.status === 'permission-denied' ? list.error : null}
            onRetry={list.retry}
            empty={
              list.search ? (
                <EmptyState title="No payouts match" description="Try clearing the search." />
              ) : filters.status === 'requested' ? (
                <EmptyState icon={<FiDollarSign />} title="Nothing to pay" description="A payout appears here when an agent asks to withdraw, or when the weekly batch runs on Thursday." />
              ) : (
                <EmptyState icon={<FiDollarSign />} title="No payouts here" description="Try another tab." />
              )
            }
            rowActions={(payout) =>
              canPay && payout.status === 'requested' ? (
                <>
                  {payout.agent_balance_frozen ? (
                    <span className="max-w-[14rem] text-caption text-danger">Balance frozen: release it in Field agents, or reject this payout.</span>
                  ) : (
                    <Button size="sm" variant="primary" icon={<FiCheck />} onClick={() => setPayTarget(payout)} aria-label={`Pay ${payout.agent_name}`}>
                      Pay
                    </Button>
                  )}
                  <Button size="sm" variant="danger-outline" icon={<FiX />} onClick={() => setRejectTarget(payout)} aria-label={`Reject payout to ${payout.agent_name}`}>
                    Reject
                  </Button>
                </>
              ) : null
            }
            sort={{ key: list.sort.column, direction: list.sort.dir }}
            onSortChange={(next) => list.setSort({ column: next.key, dir: next.direction })}
            getRowLabel={(payout) => `payout of ${formatTaka(payout.amount_bdt)} to ${payout.agent_name}`}
          />
          <Pagination page={list.page} pageSize={list.pageSize} total={list.totalCount} onPageChange={list.setPage} onPageSizeChange={list.setPageSize} />
        </>
      )}

      <PayDialog
        payout={payTarget}
        onClose={() => setPayTarget(null)}
        onConfirm={(trxId) => void payMutation.run(payTarget.id, trxId)}
        busy={payMutation.busy}
        error={payMutation.error}
      />

      <ReasonDialog
        open={Boolean(rejectTarget)}
        onClose={() => setRejectTarget(null)}
        onConfirm={({ reason }) => void rejectMutation.run(rejectTarget.id, reason)}
        decision="reject"
        title={rejectTarget ? `Reject the ${formatTaka(rejectTarget.amount_bdt)} payout to ${rejectTarget.agent_name}?` : ''}
        description="Nothing is paid. The money goes back to the agent's Payable balance and they can ask again."
        reasonRequired
        reasonHelp="The agent sees this reason in the portal."
        showNote={false}
        confirmLabel="Reject payout"
        busy={rejectMutation.busy}
        error={rejectMutation.error}
      />

      <ConfirmDialog
        open={batchOpen}
        onCancel={() => setBatchOpen(false)}
        tone="primary"
        onConfirm={() => void batchMutation.run('batch')}
        title="Create payouts for every agent who is due?"
        description={`Every approved agent whose payable balance has reached the minimum, and who has no payout waiting, gets one for their whole balance. Nothing is sent: each still needs a TrxID. This also counts as the batch for the payout week of ${thisWeek}.`}
        confirmLabel="Create payouts"
        busy={batchMutation.busy}
      />
    </div>
  )
}

export default AdminFieldAgentPayoutsSection
