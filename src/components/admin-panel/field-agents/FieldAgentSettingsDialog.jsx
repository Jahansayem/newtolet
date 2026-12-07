'use client'

import React, { useEffect, useId, useState } from 'react'
import { getFieldAgentSettings, updateFieldAgentSettings } from '../../../services/admin/fieldAgents'
import { formatTaka } from '../../../lib/fieldAgents'
import { useAdminMutation } from '../hooks/useAdminMutation'
import NotSetUpNotice from '../NotSetUpNotice'
import FormDialog from '../../ui/FormDialog'
import InlineAlert from '../../ui/InlineAlert'
import { SkeletonRows } from '../../ui/Skeleton'

const EXTRA_FIELDS = [
  {
    key: 'referral_bonus_bdt',
    label: 'Referral bonus (৳)',
    min: 0,
    max: 10000,
    step: '10',
    help: 'Paid once to the inviter when the agent they invited makes a first real earning.',
  },
  {
    key: 'referral_l1_percent',
    label: 'Referral level 1 (%)',
    min: 0,
    max: 50,
    step: '0.5',
    help: 'Share of every earning of an invited agent, paid to the inviter on top of that earning.',
  },
  {
    key: 'referral_l2_percent',
    label: 'Referral level 2 (%)',
    min: 0,
    max: 50,
    step: '0.5',
    help: "Share of every earning of an agent invited by the inviter's own invitee.",
  },
  {
    key: 'referral_months',
    label: 'Months the referral percentages are paid',
    min: 0,
    max: 120,
    step: '1',
    whole: true,
    help: "Counted from the invited agent's approval. 0 means no time limit.",
  },
  {
    key: 'min_payout_bdt',
    label: 'Minimum payout (৳)',
    min: 1,
    max: 100000,
    step: '50',
    help: 'An agent can withdraw, and is included in the weekly batch, once their payable balance reaches this.',
  },
  {
    key: 'ad_price_bdt',
    label: 'Price of an ad the agent sells (৳)',
    min: 10,
    max: 100000,
    step: '10',
    whole: true,
    help: "What a home owner pays through the agent's ad link. Applies to links created from now on.",
  },
  {
    key: 'ad_commission_percent',
    label: 'Agent share of the ad price (%)',
    min: 0,
    max: 100,
    step: '5',
    help: 'Added to the agent\'s earnings when the owner pays.',
  },
  {
    key: 'ad_days',
    label: 'Days an ad keeps the listing at the top',
    min: 1,
    max: 365,
    step: '1',
    whole: true,
    help: 'Paying again while an ad is running adds the days on.',
  },
  {
    key: 'trust_listing_approved',
    label: 'Trust points gained: listing approved',
    min: 0,
    max: 100,
    step: '1',
    whole: true,
    help: 'Given once per listing.',
  },
  {
    key: 'trust_lead_completed',
    label: 'Trust points gained: lead completed',
    min: 0,
    max: 100,
    step: '1',
    whole: true,
    help: 'Given when the customer code is entered or an admin completes the lead.',
  },
  {
    key: 'trust_listing_rejected',
    label: 'Trust points lost: listing rejected',
    min: 0,
    max: 100,
    step: '1',
    whole: true,
    help: 'Also applies when a listing is marked fake, on top of the strike.',
  },
  {
    key: 'trust_strike',
    label: 'Trust points lost: strike',
    min: 0,
    max: 100,
    step: '1',
    whole: true,
    help: 'Applies to every strike, given by hand or by marking a listing fake.',
  },
  {
    key: 'trust_refund',
    label: 'Trust points lost: customer refunded an unlock',
    min: 0,
    max: 100,
    step: '1',
    whole: true,
    help: "Applies when a refund request on one of the agent's listings is approved.",
  },
  {
    key: 'trust_suspend_days',
    label: 'Days of suspension when trust falls below 50',
    min: 1,
    max: 365,
    step: '1',
    whole: true,
    help: 'The suspension ends by itself. The score is not reset: any further loss of points while it is still below 50 suspends the agent again.',
  },
  {
    key: 'trust_hold_hours',
    label: 'Extra hold on earnings while trust is 50 to 79 (hours)',
    min: 0,
    max: 720,
    step: '1',
    whole: true,
    help: 'Added to the normal hold for every new earning of such an agent.',
  },
]

const NumberField = ({ label, value, onChange, min, max, step, disabled, invalid, error, help }) => {
  const id = useId()
  return (
    <div>
      <label htmlFor={id} className="ui-label">
        {label}
      </label>
      <input
        id={id}
        className="ui-field"
        type="number"
        inputMode="decimal"
        min={min}
        max={max}
        step={step}
        value={value}
        disabled={disabled}
        aria-invalid={invalid ? 'true' : undefined}
        aria-describedby={`${id}-help`}
        onChange={(event) => onChange(event.target.value)}
      />
      <p id={`${id}-help`} className={invalid ? 'ui-error' : 'ui-help'}>
        {invalid ? error : help}
      </p>
    </div>
  )
}

/**
 * The money and lead rules: taka per listing unlock, taka per home found: taka per listing unlock and the hold before an
 * earning becomes payable. Anyone who can see agents can read them; only
 * settings.manage can change them. A change applies to earnings made after it.
 */
const FieldAgentSettingsDialog = ({ open, onClose, canEdit = false }) => {
  const commissionId = useId()
  const holdId = useId()
  const [state, setState] = useState({ status: 'loading', data: null, error: null })
  const [commission, setCommission] = useState('')
  const [hold, setHold] = useState('')
  const [fee, setFee] = useState('')
  const [claimMinutes, setClaimMinutes] = useState('')
  const [responseHours, setResponseHours] = useState('')
  // Referral and payout rules: { referral_bonus_bdt, referral_l1_percent, ... } as typed text.
  const [extra, setExtra] = useState({})
  const [touched, setTouched] = useState(false)

  useEffect(() => {
    if (!open) return undefined
    const controller = new AbortController()
    setState({ status: 'loading', data: null, error: null })
    setTouched(false)
    void getFieldAgentSettings({ signal: controller.signal }).then((result) => {
      if (controller.signal.aborted) return
      if (result.error) {
        setState({ status: 'error', data: null, error: result.error })
        return
      }
      setState({ status: 'ready', data: result.data, error: null })
      setCommission(String(Number(result.data?.unlock_commission_bdt ?? 0)))
      setHold(String(result.data?.hold_hours ?? 0))
      // Absent until the leads migration is applied; the fields are then hidden.
      setFee(result.data?.house_finding_fee_bdt === undefined ? '' : String(Number(result.data.house_finding_fee_bdt)))
      setClaimMinutes(String(result.data?.lead_claim_minutes ?? ''))
      setResponseHours(String(result.data?.lead_response_hours ?? ''))
      setExtra(Object.fromEntries(EXTRA_FIELDS.map((field) => [field.key, result.data?.[field.key] === undefined ? '' : String(Number(result.data[field.key]))])))
    })
    return () => controller.abort()
  }, [open])

  const mutation = useAdminMutation((_key, payload) => updateFieldAgentSettings(payload), {
    successMessage: 'Agent settings saved',
    errorMessage: 'The settings could not be saved',
    onSuccess: () => onClose(),
  })

  const commissionValue = Number(commission)
  const holdValue = Number(hold)
  const commissionInvalid = commission === '' || !Number.isFinite(commissionValue) || commissionValue < 0 || commissionValue > 1000
  const holdInvalid = hold === '' || !Number.isInteger(holdValue) || holdValue < 0 || holdValue > 720
  const credits = state.data?.unlock_cost_credits
  const hasLeadSettings = state.data?.house_finding_fee_bdt !== undefined
  const feeValue = Number(fee)
  const claimValue = Number(claimMinutes)
  const responseValue = Number(responseHours)
  const feeInvalid = hasLeadSettings && (fee === '' || !Number.isFinite(feeValue) || feeValue < 0 || feeValue > 10000)
  const claimInvalid = hasLeadSettings && (!Number.isInteger(claimValue) || claimValue < 1 || claimValue > 1440)
  const responseInvalid = hasLeadSettings && (!Number.isInteger(responseValue) || responseValue < 1 || responseValue > 168)
  // A field is shown only when this database already has its setting (later migrations add them).
  const extraFields = EXTRA_FIELDS.filter((field) => state.data?.[field.key] !== undefined)
  const extraInvalid = (field) => {
    const value = Number(extra[field.key])
    return extra[field.key] === '' || !Number.isFinite(value) || value < field.min || value > field.max || (field.whole && !Number.isInteger(value))
  }
  const anyExtraInvalid = extraFields.some(extraInvalid)

  return (
    <FormDialog
      open={open}
      onClose={onClose}
      title="Agent commission settings"
      description="Changes apply to earnings made from now on. Earnings already in the ledger keep their amount and hold."
      size="lg"
      submitLabel="Save settings"
      submitDisabled={!canEdit || state.status !== 'ready'}
      busy={mutation.busy}
      error={mutation.error}
      onSubmit={() => {
        setTouched(true)
        if (commissionInvalid || holdInvalid || feeInvalid || claimInvalid || responseInvalid || anyExtraInvalid) return
        void mutation.run('settings', {
          unlock_commission_bdt: commissionValue,
          hold_hours: holdValue,
          ...(hasLeadSettings ? { house_finding_fee_bdt: feeValue, lead_claim_minutes: claimValue, lead_response_hours: responseValue } : {}),
          ...Object.fromEntries(extraFields.map((field) => [field.key, Number(extra[field.key])])),
        })
      }}
    >
      {state.status === 'loading' ? (
        <SkeletonRows rows={2} cols={1} />
      ) : state.status === 'error' ? (
        state.error.code === 'MISSING_RPC' ? (
          <NotSetUpNotice what="Agent commission settings" migration="supabase/migrations/20261211090000_field_agent_listings.sql" />
        ) : (
          <InlineAlert variant="danger">{state.error.message}</InlineAlert>
        )
      ) : (
        <>
          {!canEdit ? <InlineAlert variant="info">Only a super admin can change these. You can read them.</InlineAlert> : null}
          <div>
            <label htmlFor={commissionId} className="ui-label">
              Agent earns per listing unlock (৳)
            </label>
            <input
              id={commissionId}
              className="ui-field"
              type="number"
              inputMode="decimal"
              min={0}
              max={1000}
              step="0.5"
              value={commission}
              disabled={!canEdit}
              aria-invalid={touched && commissionInvalid ? 'true' : undefined}
              aria-describedby={`${commissionId}-help`}
              onChange={(event) => setCommission(event.target.value)}
            />
            <p id={`${commissionId}-help`} className={touched && commissionInvalid ? 'ui-error' : 'ui-help'}>
              {touched && commissionInvalid
                ? 'Enter an amount between 0 and 1,000.'
                : `Paid each time a customer unlocks the contact of a listing the agent submitted${credits ? ` (the customer spends ${credits} credits)` : ''}. Keep it below what those credits cost the customer, or an agent could profit by unlocking their own listings from a second account. 0 switches the commission off.`}
            </p>
          </div>
          <div>
            <label htmlFor={holdId} className="ui-label">
              Hold before an earning is payable (hours)
            </label>
            <input
              id={holdId}
              className="ui-field"
              type="number"
              inputMode="numeric"
              min={0}
              max={720}
              step="1"
              value={hold}
              disabled={!canEdit}
              aria-invalid={touched && holdInvalid ? 'true' : undefined}
              aria-describedby={`${holdId}-help`}
              onChange={(event) => setHold(event.target.value)}
            />
            <p id={`${holdId}-help`} className={touched && holdInvalid ? 'ui-error' : 'ui-help'}>
              {touched && holdInvalid
                ? 'Enter whole hours between 0 and 720.'
                : 'An earning is Pending for this long, then Payable. If a customer is refunded after the earning was paid out, it is taken back from later earnings.'}
            </p>
          </div>
          {hasLeadSettings ? (
            <>
              <NumberField
                label="Agent earns per home found (৳)"
                value={fee}
                onChange={setFee}
                min={0}
                max={10000}
                step="10"
                disabled={!canEdit}
                invalid={touched && feeInvalid}
                error="Enter an amount between 0 and 10,000."
                help="Paid when the customer's confirmation code is entered, or when an admin completes the lead by hand."
              />
              <NumberField
                label="Minutes a new lead stays with its own sub-district"
                value={claimMinutes}
                onChange={setClaimMinutes}
                min={1}
                max={1440}
                step="1"
                disabled={!canEdit}
                invalid={touched && claimInvalid}
                error="Enter whole minutes between 1 and 1,440."
                help="If no agent of that sub-district claims it in this time, every agent working in the district can."
              />
              <NumberField
                label="Hours an agent has to send options after claiming"
                value={responseHours}
                onChange={setResponseHours}
                min={1}
                max={168}
                step="1"
                disabled={!canEdit}
                invalid={touched && responseInvalid}
                error="Enter whole hours between 1 and 168."
                help="After this the lead returns to the pool, the agent loses 10 trust points and is not offered it again."
              />
            </>
          ) : null}
          {extraFields.map((field) => (
                <NumberField
                  key={field.key}
                  label={field.label}
                  value={extra[field.key] ?? ''}
                  onChange={(value) => setExtra((current) => ({ ...current, [field.key]: value }))}
                  min={field.min}
                  max={field.max}
                  step={field.step}
                  disabled={!canEdit}
                  invalid={touched && extraInvalid(field)}
                  error={`Enter ${field.whole ? 'a whole number' : 'a number'} between ${field.min} and ${field.max.toLocaleString('en-US')}.`}
                  help={field.help}
                />
          ))}
          {!commissionInvalid && commissionValue > 0 ? (
            <p className="ui-note text-sm">
              Example: a listing unlocked 20 times earns its agent {formatTaka(commissionValue * 20)}.
            </p>
          ) : null}
        </>
      )}
    </FormDialog>
  )
}

export default FieldAgentSettingsDialog
