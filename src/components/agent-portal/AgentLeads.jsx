'use client'

import React, { useCallback, useEffect, useId, useState } from 'react'
import { FiPhone } from 'react-icons/fi'
import {
  claimAgentLead,
  confirmAgentLead,
  getMyAgentLeads,
  markAgentLeadOptionsSent,
  sendAgentLeadCode,
} from '../../services/fieldAgentService'
import {
  FIELD_AGENT_MAX_OPEN_LEADS,
  LEAD_CODE_LENGTH,
  LEAD_NOTE_MIN_LENGTH,
  formatArea,
  formatTaka,
  getFieldAgentErrorCode,
  minutesLeft,
} from '../../lib/fieldAgents'
import Badge from '../ui/Badge'
import Button from '../ui/Button'
import InlineAlert from '../ui/InlineAlert'

const errorKey = (error) => `errors.${getFieldAgentErrorCode(error) || 'UNKNOWN'}`

/** What the customer is looking for. Shown before and after claiming. */
const Requirements = ({ t, digits, lead }) => {
  const money = (value) => digits(formatTaka(value))
  const min = Number(lead.budget_min) > 0 ? money(lead.budget_min) : null
  const max = Number(lead.budget_max) > 0 ? money(lead.budget_max) : null
  const budget = min && max ? (min === max ? min : `${min} – ${max}`) : max ? t('leads.upTo', { amount: max }) : min ? t('leads.from', { amount: min }) : null
  const rows = [
    [t('leads.wantsArea'), lead.area],
    [t('leads.budget'), budget],
    [t('leads.rooms'), lead.rooms ? digits(lead.rooms) : null],
    [t('leads.tenant'), lead.tenant_type ? t(`leads.tenantTypes.${lead.tenant_type}`) : null],
    [t('leads.moveIn'), lead.move_in_date ? digits(lead.move_in_date) : null],
  ].filter(([, value]) => value)

  return (
    <div className="space-y-1">
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
        {rows.map(([label, value]) => (
          <React.Fragment key={label}>
            <dt className="text-muted">{label}</dt>
            <dd className="text-ink">{value}</dd>
          </React.Fragment>
        ))}
      </dl>
      {lead.requirement_notes ? <p className="whitespace-pre-wrap text-sm text-ink">{lead.requirement_notes}</p> : null}
    </div>
  )
}

/** One lead the agent holds: contact, then options, then the customer's code. */
const ActiveLead = ({ t, digits, lead, onChanged }) => {
  const noteId = useId()
  const codeId = useId()
  const [note, setNote] = useState('')
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(null)
  const [message, setMessage] = useState(null)
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30000)
    return () => window.clearInterval(timer)
  }, [])

  const run = async (kind, action) => {
    setBusy(kind)
    setMessage(null)
    const { data, error } = await action()
    setBusy(null)
    if (error) {
      setMessage({ variant: 'danger', text: t(errorKey(error)) })
      // The lead may have expired or been reassigned: show the current truth.
      if (['LEAD_NOT_YOURS', 'LEAD_TAKEN', 'NOT_ACTIVE'].includes(getFieldAgentErrorCode(error))) onChanged()
      return null
    }
    return data
  }

  const sendOptions = async () => {
    if (note.trim().length < LEAD_NOTE_MIN_LENGTH) {
      setMessage({ variant: 'danger', text: t('errors.LEAD_NOTE') })
      return
    }
    if (await run('options', () => markAgentLeadOptionsSent(lead.id, note.trim()))) onChanged()
  }

  const sendCode = async () => {
    const data = await run('code', () => sendAgentLeadCode(lead.id))
    if (data) {
      setMessage({ variant: 'success', text: t('leads.codeSent', { left: digits(data.sends_left ?? 0) }) })
      onChanged()
    }
  }

  const confirm = async () => {
    if (code.length !== LEAD_CODE_LENGTH) {
      setMessage({ variant: 'danger', text: t('leads.codeInvalid') })
      return
    }
    const data = await run('confirm', () => confirmAgentLead(lead.id, code))
    if (!data) return
    if (!data.completed) {
      setCode('')
      setMessage({ variant: 'danger', text: t('phone.wrongCode', { left: digits(data.attempts_left ?? 0) }) })
      return
    }
    onChanged({ completed: true })
  }

  const left = minutesLeft(lead.respond_by, now)
  const place = formatArea(lead, { wholeDistrict: (district) => t('form.allOf', { district }) })

  return (
    <li className="space-y-3 rounded-[var(--radius-card)] border border-brand p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="font-semibold text-ink">{place}</p>
        <Badge variant="brand">{t(`leads.status.${lead.status}`)}</Badge>
      </div>

      <div className="rounded-[var(--radius-card)] bg-canvas p-3">
        <p className="text-sm font-semibold text-ink">{lead.customer_name}</p>
        {lead.customer_phone ? (
          <Button variant="primary" icon={<FiPhone />} href={`tel:${lead.customer_phone}`} className="mt-2">
            {t('leads.call', { phone: lead.customer_phone })}
          </Button>
        ) : (
          <p className="mt-1 text-sm text-muted">{t('leads.noPhone')}</p>
        )}
      </div>

      <Requirements t={t} digits={digits} lead={lead} />

      {message ? (
        <InlineAlert variant={message.variant} role="alert">
          {message.text}
        </InlineAlert>
      ) : null}

      {lead.status === 'claimed' ? (
        <div className="space-y-2">
          {left !== null ? (
            <p className={`text-sm font-semibold ${left <= 0 ? 'text-danger' : left <= 30 ? 'text-marigold-700' : 'text-ink'}`} role="status">
              {left >= 60 ? t('leads.timeLeftHours', { hours: digits(Math.floor(left / 60)), minutes: digits(left % 60) }) : t('leads.timeLeft', { minutes: digits(left) })}
            </p>
          ) : null}
          <label htmlFor={noteId} className="ui-label">
            {t('leads.noteLabel')}
          </label>
          <textarea id={noteId} className="ui-field" rows={3} maxLength={1000} value={note} aria-describedby={`${noteId}-help`} onChange={(event) => setNote(event.target.value)} />
          <p id={`${noteId}-help`} className="ui-help">
            {t('leads.noteHelp')}
          </p>
          <Button variant="primary" fullWidth busy={busy === 'options'} busyLabel={t('leads.saving')} onClick={() => void sendOptions()}>
            {t('leads.optionsSent')}
          </Button>
        </div>
      ) : (
        <div className="space-y-3">
          {lead.options_note ? (
            <p className="whitespace-pre-wrap text-sm text-muted">
              <span className="font-semibold text-ink">{t('leads.yourOptions')}</span> {lead.options_note}
            </p>
          ) : null}
          {lead.code_sends > 0 ? (
            <form
              className="space-y-2"
              onSubmit={(event) => {
                event.preventDefault()
                void confirm()
              }}
            >
              <label htmlFor={codeId} className="ui-label">
                {t('leads.codeLabel')}
              </label>
              <input
                id={codeId}
                className="ui-field text-center text-xl tracking-[0.4em]"
                type="text"
                inputMode="numeric"
                autoComplete="off"
                maxLength={LEAD_CODE_LENGTH}
                value={code}
                onChange={(event) => setCode(event.target.value.replace(/\D/g, '').slice(0, LEAD_CODE_LENGTH))}
              />
              <Button type="submit" variant="primary" fullWidth busy={busy === 'confirm'} busyLabel={t('phone.verifying')}>
                {t('leads.confirm')}
              </Button>
              <Button variant="ghost" size="sm" busy={busy === 'code'} busyLabel={t('phone.sending')} onClick={() => void sendCode()}>
                {t('phone.resend')}
              </Button>
            </form>
          ) : (
            <div className="space-y-2">
              <p className="text-sm text-ink">{lead.customer_has_phone ? t('leads.codeHelp') : t('errors.LEAD_NO_PHONE')}</p>
              {lead.customer_has_phone ? (
                <Button variant="primary" fullWidth busy={busy === 'code'} busyLabel={t('phone.sending')} onClick={() => void sendCode()}>
                  {t('leads.sendCode')}
                </Button>
              ) : null}
            </div>
          )}
        </div>
      )}
    </li>
  )
}

/**
 * Loads the agent's leads (held, pool, finished) and reloads every minute while
 * the tab is visible. Shared by the home hero (counts) and the jobs list, so the
 * page makes one request, not two.
 */
export const useAgentLeads = () => {
  const [state, setState] = useState({ status: 'loading', data: null })

  const load = useCallback(async () => {
    const { data, error } = await getMyAgentLeads()
    if (error) {
      const missing = error.code === 'PGRST202' || /could not find the function/i.test(error.message || '')
      setState((current) => (current.data && !missing ? current : { status: missing ? 'missing' : 'error', data: null }))
      return
    }
    setState({ status: 'ready', data })
  }, [])

  useEffect(() => {
    void load()
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void load()
    }, 60000)
    return () => window.clearInterval(timer)
  }, [load])

  return { ...state, reload: load }
}

/** Splits the leads payload into what the agent holds, finished work, and the pool. */
export const summarizeAgentLeads = (data) => {
  const { pool = [], mine = [] } = data || {}
  const active = mine.filter((lead) => lead.status !== 'completed')
  const done = mine.filter((lead) => lead.status === 'completed')
  return { pool, active, done, full: active.length >= FIELD_AGENT_MAX_OPEN_LEADS }
}

/**
 * Customer jobs: leads the agent holds, the pool they can claim from, and the
 * ones they finished. Hidden until the leads migration is applied.
 * Pass `leads` (from useAgentLeads) to share one load with the page.
 */
const AgentLeadsView = ({ t, digits, onEarned, leads }) => {
  const state = leads
  const load = leads.reload
  const [claiming, setClaiming] = useState(null)
  const [message, setMessage] = useState(null)

  if (state.status === 'missing') return null

  const claim = async (lead) => {
    setClaiming(lead.id)
    setMessage(null)
    const { error } = await claimAgentLead(lead.id)
    setClaiming(null)
    if (error) setMessage({ variant: 'danger', text: t(errorKey(error)) })
    void load()
  }

  const { fee_bdt: fee = 0, response_hours: responseHours = 4 } = state.data || {}
  const { pool, active, done, full } = summarizeAgentLeads(state.data)
  const money = (value) => digits(formatTaka(value))
  const placeOf = (lead) => formatArea(lead, { wholeDistrict: (district) => t('form.allOf', { district }) })

  return (
    <section className="ui-card space-y-4 p-5" aria-labelledby="agent-leads-title">
      <div>
        <h2 id="agent-leads-title" className="text-lg font-semibold text-ink">
          {t('leads.title')}
        </h2>
        <p className="mt-1 text-sm text-muted">{t('leads.help', { amount: money(fee), hours: digits(responseHours) })}</p>
      </div>

      {message ? (
        <InlineAlert variant={message.variant} role="alert" onDismiss={() => setMessage(null)}>
          {message.text}
        </InlineAlert>
      ) : null}

      {state.status === 'loading' ? (
        <p className="text-sm text-muted" role="status">
          {t('loading')}
        </p>
      ) : state.status === 'error' ? (
        <InlineAlert variant="danger" action={{ label: t('retry'), onClick: () => void load() }}>
          {t('loadFailed')}
        </InlineAlert>
      ) : (
        <>
          {active.length ? (
            <div id="agent-leads-mine" className="scroll-mt-4">
              <h3 className="mb-2 text-sm font-semibold text-ink">{t('leads.mine')}</h3>
              <ul className="space-y-3">
                {active.map((lead) => (
                  <ActiveLead
                    key={lead.id}
                    t={t}
                    digits={digits}
                    lead={lead}
                    onChanged={(result) => {
                      if (result?.completed) {
                        setMessage({ variant: 'success', text: t('leads.completed', { amount: money(fee) }) })
                        onEarned?.()
                      }
                      void load()
                    }}
                  />
                ))}
              </ul>
            </div>
          ) : null}

          <div id="agent-leads-pool" className="scroll-mt-4">
            <h3 className="mb-2 text-sm font-semibold text-ink">{t('leads.pool')}</h3>
            {pool.length === 0 ? (
              <p className="text-sm text-muted">{t('leads.poolEmpty')}</p>
            ) : (
              <ul className="space-y-3">
                {pool.map((lead) => (
                  <li key={lead.id} className="space-y-3 rounded-[var(--radius-card)] border border-line p-4">
                    <p className="font-semibold text-ink">{placeOf(lead)}</p>
                    <Requirements t={t} digits={digits} lead={lead} />
                    <Button variant="primary" fullWidth disabled={full} busy={claiming === lead.id} busyLabel={t('leads.claiming')} onClick={() => void claim(lead)}>
                      {t('leads.claim')}
                    </Button>
                  </li>
                ))}
              </ul>
            )}
            {full && pool.length ? <p className="ui-help mt-2">{t('errors.LEAD_LIMIT')}</p> : null}
          </div>

          {done.length ? (
            <div>
              <h3 className="mb-2 text-sm font-semibold text-ink">{t('leads.done')}</h3>
              <ul className="divide-y divide-line">
                {done.slice(0, 5).map((lead) => (
                  <li key={lead.id} className="flex items-center justify-between gap-2 py-2 text-sm">
                    <span className="text-ink">{placeOf(lead)}</span>
                    <span className="font-semibold tabular-nums text-ink">{money(lead.fee_bdt)}</span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </>
      )}
    </section>
  )
}

const SelfLoadingAgentLeads = (props) => <AgentLeadsView {...props} leads={useAgentLeads()} />

const AgentLeads = ({ leads = null, ...props }) => (leads ? <AgentLeadsView {...props} leads={leads} /> : <SelfLoadingAgentLeads {...props} />)

export default AgentLeads
