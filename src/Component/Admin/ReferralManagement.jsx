'use client'

import React, { useCallback, useEffect, useId, useMemo, useState } from 'react'
import { FiCheck, FiCheckCircle, FiRefreshCw, FiX } from 'react-icons/fi'
import {
  getAdminWithdrawalRequests,
  getReferralAdminOverview,
  getReferralSettings,
  saveReferralSettings,
  updateWithdrawalRequestStatus,
} from '../../services/referralService'
import { formatTaka, normalizeTrxId } from '../../lib/fieldAgents'
import { useShellHeader } from '../../components/panel/PanelShellContext'
import { useToast } from '../../components/ui/ToastProvider'
import Badge from '../../components/ui/Badge'
import Button from '../../components/ui/Button'
import EmptyState from '../../components/ui/EmptyState'
import FormDialog from '../../components/ui/FormDialog'
import InlineAlert from '../../components/ui/InlineAlert'
import ReasonDialog from '../../components/ui/ReasonDialog'
import { SkeletonRows } from '../../components/ui/Skeleton'
import TotalsStrip from '../../components/ui/TotalsStrip'

const formatDateTime = (value) =>
  value ? new Date(value).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—'

// Rejected is neutral: red is kept for what is overdue or failed.
const STATUS_META = {
  requested: { label: 'Requested', variant: 'warning' },
  approved: { label: 'Approved, not paid', variant: 'brand' },
  paid: { label: 'Paid', variant: 'success' },
  rejected: { label: 'Rejected', variant: 'neutral' },
}

/** Mark a withdrawal paid: the TrxID of the transfer is required and kept on the request. */
const PaidDialog = ({ request, onClose, onConfirm, busy, error }) => {
  const id = useId()
  const [trx, setTrx] = useState('')
  const [touched, setTouched] = useState(false)

  useEffect(() => {
    if (request) {
      setTrx('')
      setTouched(false)
    }
  }, [request])

  const normalized = normalizeTrxId(trx)
  return (
    <FormDialog
      open={Boolean(request)}
      onClose={onClose}
      title={request ? `Mark ${formatTaka(request.amount)} to ${request.user?.name || 'this user'} as paid` : ''}
      description="Send the money first, then enter the TrxID from the bKash or Nagad confirmation. A withdrawal is only marked paid with a TrxID."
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
      {request ? (
        <p className="ui-note text-sm tabular-nums">
          Send to {request.wallet?.banking_type || 'wallet'} · {request.wallet?.account_number || 'no account number on file'}
        </p>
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
          {touched && !normalized ? 'Enter the TrxID: 6 to 40 letters and digits.' : 'Saved in the request note.'}
        </p>
      </div>
    </FormDialog>
  )
}

/**
 * The earlier referral programme ("Earn Money"). It earns nothing new: field agents
 * replaced it (prd-field-agents.md, section 9). This screen stays so the withdrawal
 * requests of people who never became agents can still be paid.
 */
const ReferralManagement = () => {
  const toast = useToast()
  const [settings, setSettings] = useState(null)
  const [overview, setOverview] = useState(null)
  const [withdrawals, setWithdrawals] = useState([])
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState(null)
  const [busyId, setBusyId] = useState(null)
  const [paidTarget, setPaidTarget] = useState(null)
  const [rejectTarget, setRejectTarget] = useState(null)
  const [dialogError, setDialogError] = useState(null)

  const loadData = useCallback(async () => {
    setLoading(true)
    const [nextSettings, nextOverview, nextWithdrawals] = await Promise.all([getReferralSettings(), getReferralAdminOverview(), getAdminWithdrawalRequests()])
    setSettings(nextSettings)
    setOverview(nextOverview)
    setWithdrawals(nextWithdrawals || [])
    setLoading(false)
  }, [])

  useEffect(() => {
    void loadData()
  }, [loadData])

  const headerActions = useMemo(
    () => (
      <Button variant="secondary" icon={<FiRefreshCw />} onClick={() => void loadData()} busy={loading} busyLabel="Refreshing…">
        Refresh
      </Button>
    ),
    [loadData, loading]
  )
  useShellHeader({ actions: headerActions })

  const handleSave = async (event) => {
    event.preventDefault()
    setSaving(true)
    setSaveError(null)
    const { error } = await saveReferralSettings(settings)
    setSaving(false)
    if (error) {
      setSaveError(error.message || 'The settings could not be saved.')
      return
    }
    toast.success('Referral settings saved')
    await loadData()
  }

  /** Returns true when the change was saved. */
  const updateStatus = async (request, status, note = '') => {
    setBusyId(request.id)
    setDialogError(null)
    const { error } = await updateWithdrawalRequestStatus(request.id, status, note)
    setBusyId(null)
    if (error) {
      const message = error.message || 'The withdrawal could not be updated.'
      setDialogError(message)
      toast.error('The withdrawal was not updated', { description: message })
      return false
    }
    toast.success(status === 'paid' ? 'Withdrawal marked as paid' : status === 'approved' ? 'Withdrawal approved' : 'Withdrawal rejected')
    await loadData()
    return true
  }

  const setField = (key) => (event) => {
    const { type, checked, value } = event.target
    setSettings((current) => ({ ...current, [key]: type === 'checkbox' ? checked : type === 'number' ? Number(value) : value }))
  }

  return (
    <div className="space-y-6">
      <InlineAlert variant="info" title="This programme is closed to new earnings">
        Field agents replaced it. An agent&apos;s old balance moves into their agent wallet when they are approved; everyone else can still withdraw what they earned here.
      </InlineAlert>

      <TotalsStrip
        ariaLabel="Earn Money totals"
        loading={loading && !overview}
        cells={[
          { label: 'Commissions, all time', value: overview ? formatTaka(overview.totalCommissions) : null },
          { label: 'Still withdrawable', value: overview ? formatTaka(overview.availableCommissions) : null },
          { label: 'Requested', value: overview ? formatTaka(overview.requestedWithdrawals) : null },
          { label: 'Paid out', value: overview ? formatTaka(overview.paidWithdrawals) : null },
        ]}
      />

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1.2fr)_minmax(0,0.8fr)]">
        <section className="ui-card p-5 sm:p-6" aria-labelledby="earn-withdrawals">
          <h2 id="earn-withdrawals" className="text-lg font-semibold text-ink">
            Withdrawal requests
          </h2>

          {loading && withdrawals.length === 0 ? (
            <div className="mt-4">
              <SkeletonRows rows={3} cols={2} />
            </div>
          ) : withdrawals.length === 0 ? (
            <div className="mt-4">
              <EmptyState title="No withdrawal requests" description="Requests from the earlier referral programme appear here." />
            </div>
          ) : (
            <ul className="mt-4 divide-y divide-line">
              {withdrawals.map((request) => {
                const meta = STATUS_META[request.status] || { label: request.status, variant: 'neutral' }
                const busy = busyId === request.id
                return (
                  <li key={request.id} className="flex flex-col gap-3 py-4 first:pt-0 last:pb-0 sm:flex-row sm:items-start sm:justify-between">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="font-semibold text-ink">{request.user?.name || 'Unknown user'}</p>
                        <Badge variant={meta.variant}>{meta.label}</Badge>
                      </div>
                      <p className="mt-1 text-sm tabular-nums text-muted">{request.user?.phone || request.user?.email || 'No contact'}</p>
                      <p className="text-sm tabular-nums text-ink">
                        {request.wallet?.banking_type || 'Wallet'} · {request.wallet?.account_number || 'No account number'}
                      </p>
                      <p className="text-caption tabular-nums text-muted">Requested {formatDateTime(request.requested_at)}</p>
                      {request.admin_note ? <p className="mt-1 break-words text-caption text-ink">Note: {request.admin_note}</p> : null}
                    </div>

                    <div className="flex flex-col gap-2 sm:items-end">
                      <p className="text-2xl font-bold tabular-nums text-ink">{formatTaka(request.amount)}</p>
                      <div className="flex flex-wrap gap-2">
                        {request.status === 'requested' ? (
                          <>
                            <Button size="sm" variant="primary" icon={<FiCheck />} busy={busy} onClick={() => void updateStatus(request, 'approved')}>
                              Approve
                            </Button>
                            <Button size="sm" variant="danger-outline" icon={<FiX />} onClick={() => setRejectTarget(request)}>
                              Reject
                            </Button>
                          </>
                        ) : null}
                        {request.status === 'approved' ? (
                          <Button size="sm" variant="primary" icon={<FiCheckCircle />} onClick={() => setPaidTarget(request)}>
                            Mark paid
                          </Button>
                        ) : null}
                      </div>
                    </div>
                  </li>
                )
              })}
            </ul>
          )}
        </section>

        <form className="ui-card p-5 sm:p-6" onSubmit={handleSave} aria-labelledby="earn-settings">
          <h2 id="earn-settings" className="text-lg font-semibold text-ink">
            Programme settings
          </h2>
          <p className="mt-1 text-sm text-muted">Kept for the record. Only the minimum withdrawal still affects anyone.</p>

          {loading && !settings ? (
            <div className="mt-4">
              <SkeletonRows rows={4} cols={1} />
            </div>
          ) : (
            <div className="mt-4 space-y-4">
              <label className="flex items-center gap-3 text-sm text-ink">
                <input type="checkbox" className="h-5 w-5 accent-brand" checked={Boolean(settings?.referral_enabled)} onChange={setField('referral_enabled')} />
                Referral rewards enabled
              </label>

              <div>
                <label htmlFor="earn-commission-type" className="ui-label">
                  Commission type
                </label>
                <select id="earn-commission-type" className="ui-field" value={settings?.referral_commission_type || 'percentage'} onChange={setField('referral_commission_type')}>
                  <option value="percentage">Percentage</option>
                  <option value="fixed">Fixed amount</option>
                </select>
              </div>

              <div>
                <label htmlFor="earn-commission-value" className="ui-label">
                  Commission value
                </label>
                <input id="earn-commission-value" className="ui-field" type="number" value={settings?.referral_commission_value || 0} onChange={setField('referral_commission_value')} />
              </div>

              <div>
                <label htmlFor="earn-bonus-percent" className="ui-label">
                  Bonus percent
                </label>
                <input id="earn-bonus-percent" className="ui-field" type="number" value={settings?.referral_bonus_percent || 0} onChange={setField('referral_bonus_percent')} />
              </div>

              <div>
                <label htmlFor="earn-bonus-frequency" className="ui-label">
                  Bonus frequency
                </label>
                <select id="earn-bonus-frequency" className="ui-field" value={settings?.referral_bonus_frequency || 'every_purchase'} onChange={setField('referral_bonus_frequency')}>
                  <option value="every_purchase">Every purchase</option>
                  <option value="first_purchase">First purchase only</option>
                </select>
              </div>

              <div>
                <label htmlFor="earn-min-withdrawal" className="ui-label">
                  Minimum withdrawal (৳)
                </label>
                <input id="earn-min-withdrawal" className="ui-field" type="number" value={settings?.min_withdrawal_amount || 0} onChange={setField('min_withdrawal_amount')} />
              </div>

              {saveError ? <InlineAlert variant="danger">{saveError}</InlineAlert> : null}

              <Button type="submit" variant="primary" busy={saving} busyLabel="Saving…">
                Save settings
              </Button>
            </div>
          )}
        </form>
      </div>

      <PaidDialog
        request={paidTarget}
        onClose={() => setPaidTarget(null)}
        busy={Boolean(paidTarget) && busyId === paidTarget.id}
        error={paidTarget ? dialogError : null}
        onConfirm={async (trxId) => {
          if (await updateStatus(paidTarget, 'paid', `TrxID ${trxId}`)) setPaidTarget(null)
        }}
      />

      <ReasonDialog
        open={Boolean(rejectTarget)}
        onClose={() => setRejectTarget(null)}
        decision="reject"
        title={rejectTarget ? `Reject the ${formatTaka(rejectTarget.amount)} withdrawal of ${rejectTarget.user?.name || 'this user'}?` : ''}
        description="Nothing is paid and the amount returns to their withdrawable balance."
        reasonRequired
        reasonHelp="Saved in the request note."
        showNote={false}
        confirmLabel="Reject withdrawal"
        busy={Boolean(rejectTarget) && busyId === rejectTarget.id}
        error={rejectTarget ? dialogError : null}
        onConfirm={async ({ reason }) => {
          if (await updateStatus(rejectTarget, 'rejected', reason)) setRejectTarget(null)
        }}
      />
    </div>
  )
}

export default ReferralManagement
