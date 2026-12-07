'use client'

import React, { useEffect, useId, useMemo, useRef, useState } from 'react'
import { FiCheckCircle, FiPlus, FiX } from 'react-icons/fi'
import locationBundle from '../../thetolet_locations_bundle.json'
import { requestAgentPhoneOtp, submitAgentApplication, verifyAgentPhoneOtp } from '../../services/fieldAgentService'
import {
  FIELD_AGENT_MAX_AREAS,
  FIELD_AGENT_OTP_LENGTH,
  PAYOUT_METHODS,
  addArea,
  areaKey,
  formatArea,
  getFieldAgentErrorCode,
  normalizeBdPhone,
  removeArea,
  validateAgentApplication,
} from '../../lib/fieldAgents'
import Button from '../ui/Button'
import InlineAlert from '../ui/InlineAlert'

const DIVISIONS = locationBundle.divisions || []

const errorKey = (error) => `errors.${getFieldAgentErrorCode(error) || 'UNKNOWN'}`

/** Step 1: prove the phone number with a texted code. */
const PhoneStep = ({ t, digits, initialPhone, onVerified }) => {
  const phoneId = useId()
  const codeId = useId()
  const codeRef = useRef(null)
  const [phone, setPhone] = useState(initialPhone || '')
  const [sentTo, setSentTo] = useState(null)
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(null)
  const [message, setMessage] = useState(null)
  const [resendAt, setResendAt] = useState(0)
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    if (!sentTo) return undefined
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [sentTo])

  const secondsLeft = Math.max(0, Math.ceil((resendAt - now) / 1000))

  const send = async () => {
    const normalized = normalizeBdPhone(phone)
    if (!normalized) {
      setMessage({ variant: 'danger', text: t('phone.invalid') })
      return
    }
    setBusy('send')
    setMessage(null)
    const { data, error } = await requestAgentPhoneOtp(normalized)
    setBusy(null)
    if (error) {
      setMessage({ variant: 'danger', text: t(errorKey(error)) })
      return
    }
    setSentTo(data?.phone || normalized)
    setCode('')
    setResendAt(Date.now() + (data?.resend_in_seconds || 60) * 1000)
    setNow(Date.now())
    window.setTimeout(() => codeRef.current?.focus(), 0)
  }

  const verify = async () => {
    if (code.length !== FIELD_AGENT_OTP_LENGTH) {
      setMessage({ variant: 'danger', text: t('phone.codeInvalid') })
      return
    }
    setBusy('verify')
    setMessage(null)
    const { data, error } = await verifyAgentPhoneOtp(code)
    setBusy(null)
    if (error) {
      setMessage({ variant: 'danger', text: t(errorKey(error)) })
      return
    }
    if (!data?.verified) {
      setCode('')
      setMessage({ variant: 'danger', text: t('phone.wrongCode', { left: digits(data?.attempts_left ?? 0) }) })
      codeRef.current?.focus()
      return
    }
    onVerified(data.phone)
  }

  return (
    <section className="ui-card space-y-4 p-5" aria-labelledby={`${phoneId}-title`}>
      <div>
        <h2 id={`${phoneId}-title`} className="text-lg font-semibold text-ink">
          {t('phone.title')}
        </h2>
        <p className="mt-1 text-sm text-muted">{t('phone.help')}</p>
      </div>

      {message ? (
        <InlineAlert variant={message.variant} role="alert">
          {message.text}
        </InlineAlert>
      ) : null}

      {!sentTo ? (
        <form
          className="space-y-3"
          onSubmit={(event) => {
            event.preventDefault()
            void send()
          }}
        >
          <div>
            <label htmlFor={phoneId} className="ui-label">
              {t('phone.label')}
            </label>
            <input
              id={phoneId}
              className="ui-field"
              type="tel"
              inputMode="numeric"
              autoComplete="tel-national"
              placeholder={t('phone.placeholder')}
              value={phone}
              onChange={(event) => setPhone(event.target.value)}
            />
          </div>
          <Button type="submit" variant="primary" fullWidth busy={busy === 'send'} busyLabel={t('phone.sending')}>
            {t('phone.send')}
          </Button>
        </form>
      ) : (
        <form
          className="space-y-3"
          onSubmit={(event) => {
            event.preventDefault()
            void verify()
          }}
        >
          <p className="text-sm text-ink" role="status">
            {t('phone.sentTo', { phone: sentTo })}
          </p>
          <div>
            <label htmlFor={codeId} className="ui-label">
              {t('phone.codeLabel')}
            </label>
            <input
              ref={codeRef}
              id={codeId}
              className="ui-field text-center text-xl tracking-[0.4em]"
              type="text"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={FIELD_AGENT_OTP_LENGTH}
              value={code}
              onChange={(event) => setCode(event.target.value.replace(/\D/g, '').slice(0, FIELD_AGENT_OTP_LENGTH))}
            />
          </div>
          <Button type="submit" variant="primary" fullWidth busy={busy === 'verify'} busyLabel={t('phone.verifying')}>
            {t('phone.verify')}
          </Button>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Button variant="ghost" size="sm" disabled={secondsLeft > 0} busy={busy === 'send'} busyLabel={t('phone.sending')} onClick={() => void send()}>
              {secondsLeft > 0 ? t('phone.resendIn', { seconds: digits(secondsLeft) }) : t('phone.resend')}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                setSentTo(null)
                setMessage(null)
              }}
            >
              {t('phone.change')}
            </Button>
          </div>
        </form>
      )}
    </section>
  )
}

/** One image input with a preview. `capture` opens the front camera on phones. */
const PhotoField = ({ t, label, help = null, file, onChange, error = null, capture = undefined }) => {
  const id = useId()
  const [preview, setPreview] = useState(null)

  useEffect(() => {
    if (!file) {
      setPreview(null)
      return undefined
    }
    const url = URL.createObjectURL(file)
    setPreview(url)
    return () => URL.revokeObjectURL(url)
  }, [file])

  return (
    <div>
      <span className="ui-label" id={`${id}-label`}>
        {label}
      </span>
      <div className="flex items-center gap-3">
        {preview ? (
          <img src={preview} alt="" className="h-20 w-28 shrink-0 rounded-[var(--radius-card)] border border-line object-cover" />
        ) : (
          <div className={`h-20 w-28 shrink-0 rounded-[var(--radius-card)] border border-dashed ${error ? 'border-danger' : 'border-line'} bg-canvas`} aria-hidden="true" />
        )}
        <label htmlFor={id} className="ui-btn ui-btn-secondary cursor-pointer">
          {file ? t('form.changePhoto') : t('form.choosePhoto')}
        </label>
        <input
          id={id}
          className="sr-only"
          type="file"
          accept="image/jpeg,image/png,image/webp"
          capture={capture}
          aria-labelledby={`${id}-label`}
          aria-invalid={error ? 'true' : undefined}
          aria-describedby={error ? `${id}-error` : help ? `${id}-help` : undefined}
          onChange={(event) => {
            const next = event.target.files?.[0] || null
            if (next) onChange(next)
            event.target.value = ''
          }}
        />
      </div>
      {error ? (
        <p id={`${id}-error`} className="ui-error" role="alert">
          {error}
        </p>
      ) : help ? (
        <p id={`${id}-help`} className="ui-help">
          {help}
        </p>
      ) : null}
    </div>
  )
}

const AreaPicker = ({ t, areas, onChange, error = null }) => {
  const id = useId()
  const [division, setDivision] = useState('')
  const [district, setDistrict] = useState('')
  const [upazila, setUpazila] = useState('')

  const districts = useMemo(() => DIVISIONS.find((item) => item.id === division)?.districts || [], [division])
  const upazilas = useMemo(() => districts.find((item) => item.name === district)?.upazillas || [], [districts, district])
  const full = areas.length >= FIELD_AGENT_MAX_AREAS
  const label = (area) => formatArea(area, { wholeDistrict: (name) => t('form.allOf', { district: name }) })

  return (
    <fieldset className="space-y-3">
      <legend className="ui-label">{t('form.areasTitle')}</legend>
      <p className="ui-help" id={`${id}-help`}>
        {t('form.areasHelp', { max: FIELD_AGENT_MAX_AREAS })}
      </p>

      {areas.length ? (
        <ul className="flex flex-wrap gap-2">
          {areas.map((area) => (
            <li key={areaKey(area)} className="flex items-center gap-1 rounded-full border border-line bg-canvas py-1 pl-3 pr-1 text-sm text-ink">
              {label(area)}
              <button
                type="button"
                className="flex h-6 w-6 items-center justify-center rounded-full text-muted hover:bg-line hover:text-ink"
                aria-label={t('form.removeArea', { area: label(area) })}
                onClick={() => onChange(removeArea(areas, area))}
              >
                <FiX aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
      ) : null}

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <div>
          <label htmlFor={`${id}-division`} className="ui-label">
            {t('form.division')}
          </label>
          <select
            id={`${id}-division`}
            className="ui-field"
            value={division}
            disabled={full}
            onChange={(event) => {
              setDivision(event.target.value)
              setDistrict('')
              setUpazila('')
            }}
          >
            <option value="">{t('form.choose')}</option>
            {DIVISIONS.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor={`${id}-district`} className="ui-label">
            {t('form.district')}
          </label>
          <select
            id={`${id}-district`}
            className="ui-field"
            value={district}
            disabled={full || !division}
            onChange={(event) => {
              setDistrict(event.target.value)
              setUpazila('')
            }}
          >
            <option value="">{t('form.choose')}</option>
            {districts.map((item) => (
              <option key={item.id || item.name} value={item.name}>
                {item.name}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor={`${id}-upazila`} className="ui-label">
            {t('form.upazila')}
          </label>
          <select id={`${id}-upazila`} className="ui-field" value={upazila} disabled={full || !district} onChange={(event) => setUpazila(event.target.value)}>
            <option value="">{t('form.wholeDistrict')}</option>
            {upazilas.map((item) => (
              <option key={item.name} value={item.name}>
                {item.name}
              </option>
            ))}
          </select>
        </div>
      </div>
      <Button
        variant="secondary"
        icon={<FiPlus />}
        disabled={full || !district}
        onClick={() => {
          onChange(addArea(areas, { district, upazila }))
          setUpazila('')
        }}
      >
        {t('form.addArea')}
      </Button>
      {error ? (
        <p className="ui-error" role="alert">
          {error}
        </p>
      ) : null}
    </fieldset>
  )
}

/**
 * The application: phone proof, then KYC details. Used for a first application
 * and to correct a rejected one (`agent` then prefills what can be reused; the
 * photos are always taken again).
 */
const AgentApplicationForm = ({ t, digits, userId, agent = null, verifiedPhone = null, defaultReferralCode = '', onSubmitted, aside = null }) => {
  const formId = useId()
  const [phone, setPhone] = useState(verifiedPhone)
  const [form, setForm] = useState(() => ({
    fullName: agent?.full_name || '',
    nidNumber: agent?.nid_number || '',
    payoutMethod: agent?.payout_method || 'bkash',
    payoutNumber: agent?.payout_number || '',
    areas: Array.isArray(agent?.areas) ? agent.areas : [],
    referralCode: agent ? '' : defaultReferralCode,
    nidFront: null,
    nidBack: null,
    selfie: null,
    agree: false,
  }))
  const [errors, setErrors] = useState({})
  const [busy, setBusy] = useState(false)
  const [submitError, setSubmitError] = useState(null)
  const alertRef = useRef(null)

  const set = (key) => (value) => {
    setForm((current) => ({ ...current, [key]: value }))
    setErrors((current) => (current[key] ? { ...current, [key]: undefined } : current))
  }
  const fieldError = (key) => (errors[key] ? t(`fieldErrors.${errors[key]}`) : null)

  const submit = async (event) => {
    event.preventDefault()
    if (busy) return
    const { values, errors: found, valid } = validateAgentApplication(form)
    const nextErrors = form.agree ? found : { ...found, agree: 'agree' }
    setErrors(nextErrors)
    if (!valid || !form.agree) {
      setSubmitError(t('form.fixErrors'))
      window.setTimeout(() => alertRef.current?.focus(), 0)
      return
    }
    setBusy(true)
    setSubmitError(null)
    const { data, error } = await submitAgentApplication({
      userId,
      values,
      files: { nidFront: form.nidFront, nidBack: form.nidBack, selfie: form.selfie },
    })
    setBusy(false)
    if (error) {
      const code = getFieldAgentErrorCode(error)
      // The phone proof lasts 24 hours; send the agent back to step 1 when it ran out.
      if (code === 'PHONE_UNVERIFIED') setPhone(null)
      setSubmitError(t(errorKey(error)))
      window.setTimeout(() => alertRef.current?.focus(), 0)
      return
    }
    onSubmitted(data)
  }

  const steps = (
    <ol className="flex gap-2 text-sm lg:flex-col" aria-label={t('form.title')}>
      {['phone', 'details'].map((step, index) => {
        const done = step === 'phone' && Boolean(phone)
        const current = (step === 'phone') === !phone
        return (
          <li
            key={step}
            aria-current={current ? 'step' : undefined}
            className={`flex flex-1 items-center gap-2 rounded-[var(--radius-card)] border px-3 py-2 lg:py-2.5 ${
              current ? 'border-brand bg-brand font-semibold text-white' : done ? 'border-transparent bg-brand-soft text-ink' : 'border-line bg-surface text-muted'
            }`}
          >
            {done ? <FiCheckCircle className="shrink-0 text-brand" aria-hidden="true" /> : <span className="tabular-nums" aria-hidden="true">{digits(index + 1)}.</span>}
            {t(`steps.${step}`)}
          </li>
        )
      })}
    </ol>
  )

  // Phones: steps above the form. Desktop: the form on the left, steps and the checklist in a side column that stays in view.
  const frame = (body) => (
    <div className="space-y-4 lg:grid lg:grid-cols-[minmax(0,1fr)_21rem] lg:items-start lg:gap-8 lg:space-y-0">
      <div className="space-y-4 lg:sticky lg:top-6 lg:order-2">
        {steps}
        {aside ? <div className="hidden lg:block">{aside}</div> : null}
      </div>
      <div className="min-w-0">{body}</div>
    </div>
  )

  if (!phone) return frame(<PhoneStep t={t} digits={digits} initialPhone={agent?.phone || ''} onVerified={setPhone} />)

  return frame(
      <form className="ui-card space-y-5 p-5" onSubmit={submit} noValidate aria-labelledby={`${formId}-title`}>
        <h2 id={`${formId}-title`} className="text-lg font-semibold text-ink">
          {t('form.title')}
        </h2>

        <p className="flex flex-wrap items-center gap-2 text-sm text-ink">
          <FiCheckCircle className="text-success" aria-hidden="true" />
          {t('phone.verified')}: <span className="font-semibold tabular-nums">{phone}</span>
          <Button variant="ghost" size="sm" onClick={() => setPhone(null)}>
            {t('phone.change')}
          </Button>
        </p>

        <div>
          <label htmlFor={`${formId}-name`} className="ui-label">
            {t('form.fullName')}
          </label>
          <input
            id={`${formId}-name`}
            className="ui-field"
            type="text"
            autoComplete="name"
            maxLength={80}
            value={form.fullName}
            aria-invalid={errors.fullName ? 'true' : undefined}
            onChange={(event) => set('fullName')(event.target.value)}
          />
          {errors.fullName ? (
            <p className="ui-error" role="alert">
              {fieldError('fullName')}
            </p>
          ) : null}
        </div>

        <div>
          <label htmlFor={`${formId}-nid`} className="ui-label">
            {t('form.nidNumber')}
          </label>
          <input
            id={`${formId}-nid`}
            className="ui-field"
            type="text"
            inputMode="numeric"
            maxLength={20}
            value={form.nidNumber}
            aria-invalid={errors.nidNumber ? 'true' : undefined}
            aria-describedby={`${formId}-nid-help`}
            onChange={(event) => set('nidNumber')(event.target.value)}
          />
          <p id={`${formId}-nid-help`} className={errors.nidNumber ? 'ui-error' : 'ui-help'} role={errors.nidNumber ? 'alert' : undefined}>
            {errors.nidNumber ? fieldError('nidNumber') : t('form.nidNumberHelp')}
          </p>
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <PhotoField t={t} label={t('form.nidFront')} file={form.nidFront} onChange={set('nidFront')} error={fieldError('nidFront')} capture="environment" />
          <PhotoField t={t} label={t('form.nidBack')} file={form.nidBack} onChange={set('nidBack')} capture="environment" />
        </div>
        <PhotoField t={t} label={t('form.selfie')} help={t('form.selfieHelp')} file={form.selfie} onChange={set('selfie')} error={fieldError('selfie')} capture="user" />

        <fieldset>
          <legend className="ui-label">{t('form.payoutMethod')}</legend>
          <div className="flex flex-wrap gap-2">
            {PAYOUT_METHODS.map((method) => (
              <label
                key={method.value}
                className={`flex cursor-pointer items-center gap-2 rounded-[var(--radius-card)] border px-4 py-2 text-sm ${form.payoutMethod === method.value ? 'border-brand font-semibold text-ink' : 'border-line text-muted'}`}
              >
                <input type="radio" name={`${formId}-payout`} value={method.value} checked={form.payoutMethod === method.value} onChange={() => set('payoutMethod')(method.value)} />
                {method.label}
              </label>
            ))}
          </div>
        </fieldset>

        <div>
          <label htmlFor={`${formId}-payout-number`} className="ui-label">
            {t('form.payoutNumber')}
          </label>
          <input
            id={`${formId}-payout-number`}
            className="ui-field"
            type="tel"
            inputMode="numeric"
            placeholder={t('phone.placeholder')}
            value={form.payoutNumber}
            aria-invalid={errors.payoutNumber ? 'true' : undefined}
            aria-describedby={`${formId}-payout-help`}
            onChange={(event) => set('payoutNumber')(event.target.value)}
          />
          <p id={`${formId}-payout-help`} className={errors.payoutNumber ? 'ui-error' : 'ui-help'} role={errors.payoutNumber ? 'alert' : undefined}>
            {errors.payoutNumber ? fieldError('payoutNumber') : t('form.payoutHelp')}
          </p>
        </div>

        <AreaPicker t={t} areas={form.areas} onChange={set('areas')} error={fieldError('areas')} />

        {/* The referrer is fixed on the first application and never changes. */}
        {!agent ? (
          <div>
            <label htmlFor={`${formId}-referral`} className="ui-label">
              {t('form.referralCode')}
            </label>
            <input
              id={`${formId}-referral`}
              className="ui-field uppercase"
              type="text"
              autoCapitalize="characters"
              maxLength={7}
              value={form.referralCode}
              aria-invalid={errors.referralCode ? 'true' : undefined}
              aria-describedby={`${formId}-referral-help`}
              onChange={(event) => set('referralCode')(event.target.value.toUpperCase())}
            />
            <p id={`${formId}-referral-help`} className={errors.referralCode ? 'ui-error' : 'ui-help'} role={errors.referralCode ? 'alert' : undefined}>
              {errors.referralCode ? fieldError('referralCode') : t('form.referralHelp')}
            </p>
          </div>
        ) : null}

        <div>
          <label className="flex items-start gap-2 text-sm text-ink">
            <input type="checkbox" className="mt-1" checked={form.agree} aria-invalid={errors.agree ? 'true' : undefined} onChange={(event) => set('agree')(event.target.checked)} />
            <span>{t('form.agree')}</span>
          </label>
          {errors.agree ? (
            <p className="ui-error" role="alert">
              {fieldError('agree')}
            </p>
          ) : null}
        </div>

        {submitError ? (
          <div ref={alertRef} tabIndex={-1} className="outline-none">
            <InlineAlert variant="danger" role="alert">
              {submitError}
            </InlineAlert>
          </div>
        ) : null}

        <Button type="submit" variant="primary" size="lg" fullWidth busy={busy} busyLabel={t('form.submitting')}>
          {t('form.submit')}
        </Button>
      </form>
  )
}

export default AgentApplicationForm
