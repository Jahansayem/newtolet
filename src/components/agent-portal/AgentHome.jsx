'use client'

import React, { useCallback, useEffect, useState } from 'react'
import { FiAlertTriangle, FiArrowDown, FiCheckCircle, FiCopy, FiInfo, FiPlus } from 'react-icons/fi'
import { getMyAgentListings, getMyAgentPayouts, getMyAgentReferrals, getMyAgentWallet, requestAgentPayout } from '../../services/fieldAgentService'
import { buildEditPropertyHref, buildPageHref } from '../../lib/routePaths'
import {
  FIELD_AGENT_MIN_PHOTOS,
  FIELD_AGENT_STRIKE_LIMIT,
  LEDGER_STATE_META,
  formatArea,
  formatTaka,
  getAgentListingStatusMeta,
  getFieldAgentErrorCode,
  getFieldAgentStatusMeta,
  getLedgerEntryState,
  getPayoutStatusMeta,
  getPayoutMethodLabel,
  getTrustBand,
  maskDigits,
  minutesLeft,
} from '../../lib/fieldAgents'
import Badge from '../ui/Badge'
import Button from '../ui/Button'
import InlineAlert from '../ui/InlineAlert'
import AgentAds from './AgentAds'
import AgentLeads, { summarizeAgentLeads, useAgentLeads } from './AgentLeads'

const REFERRAL_LINK_BASE = 'https://agents.newtolet.com/?ref='

/** Loads one portal resource; a database without phase 2 reads as "not open yet". */
const useResource = (fetcher) => {
  const [state, setState] = useState({ status: 'loading', data: null })

  const load = useCallback(async () => {
    setState((current) => ({ ...current, status: current.data ? 'refreshing' : 'loading' }))
    const { data, error } = await fetcher()
    if (error) {
      const missing = error.code === 'PGRST202' || /could not find the function/i.test(error.message || '')
      setState({ status: missing ? 'missing' : 'error', data: null })
      return
    }
    setState({ status: 'ready', data })
  }, [fetcher])

  useEffect(() => {
    void load()
  }, [load])

  return { ...state, reload: load }
}

/** Withdraw button, its conditions, and the agent's payout history. Hidden until payouts exist in the database. */
const Payouts = ({ t, digits, language, agent, balances, payouts, onChanged }) => {
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState(null)
  if (payouts.status !== 'ready') return null

  const money = (value) => digits(formatTaka(value))
  const when = (value) => digits(new Date(value).toLocaleDateString(language === 'bn' ? 'bn-BD' : 'en-GB', { day: 'numeric', month: 'short' }))
  const rows = payouts.data?.payouts || []
  const minimum = Number(payouts.data?.min_payout_bdt || 0)
  const open = rows.find((row) => row.status === 'requested')
  const payable = Number(balances.payable || 0)
  const blocked = agent.balance_frozen ? t('status.frozen') : open ? t('wallet.withdrawOpen', { amount: money(open.amount_bdt) }) : payable < minimum ? t('wallet.withdrawMin', { amount: money(minimum) }) : null

  const request = async () => {
    setBusy(true)
    setMessage(null)
    const { error } = await requestAgentPayout()
    setBusy(false)
    setMessage(error ? { variant: 'danger', text: t(`errors.${getFieldAgentErrorCode(error) || 'UNKNOWN'}`) } : { variant: 'success', text: t('wallet.withdrawDone') })
    onChanged()
  }

  return (
    <div className="space-y-3">
      {message ? (
        <InlineAlert variant={message.variant} role="alert">
          {message.text}
        </InlineAlert>
      ) : null}
      <Button variant="primary" size="lg" fullWidth className="ui-btn-gold min-h-12" disabled={Boolean(blocked)} busy={busy} busyLabel={t('wallet.withdrawing')} onClick={() => void request()}>
        {blocked || payable <= 0 ? t('wallet.withdraw') : t('wallet.withdrawAmount', { amount: money(payable) })}
      </Button>
      <p className="ui-help">{blocked || t('wallet.withdrawHelp', { number: maskDigits(agent.payout_number) })}</p>

      {rows.length ? (
        <div>
          <h3 className="text-sm font-semibold text-ink">{t('wallet.payouts')}</h3>
          <ul className="mt-2 divide-y divide-line">
            {rows.map((row) => (
              <li key={row.id} className="flex items-center justify-between gap-2 py-2 text-sm">
                <div className="min-w-0">
                  <p className="text-ink">{when(row.requested_at)}</p>
                  <p className="truncate text-caption text-muted">
                    {row.status === 'paid' ? `TrxID ${row.trx_id}` : row.status === 'rejected' ? row.reject_reason : t('wallet.payoutWaiting')}
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <span className="font-semibold tabular-nums text-ink">{money(row.amount_bdt)}</span>
                  <Badge variant={getPayoutStatusMeta(row.status).variant}>{t(`wallet.payoutStatus.${row.status}`)}</Badge>
                </div>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  )
}

/** Who the agent invited and what that has earned them. */
const Referrals = ({ t, digits, referrals }) => {
  if (referrals.status !== 'ready') return null
  const { referred = [], earned_bdt: earned = 0, bonus_bdt: bonus = 0, l1_percent: l1 = 0, l2_percent: l2 = 0, months = 0 } = referrals.data || {}
  const money = (value) => digits(formatTaka(value))
  return (
    <div className="space-y-2 border-t border-line pt-3">
      <p className="text-sm text-ink">
        {t('referrals.rules', { bonus: money(bonus), l1: digits(Number(l1)), l2: digits(Number(l2)) })}
        {Number(months) > 0 ? ` ${t('referrals.months', { months: digits(months) })}` : ''}
      </p>
      <p className="text-sm font-semibold text-ink">{t('referrals.summary', { count: digits(referred.length), amount: money(earned) })}</p>
      {referred.length ? (
        <ul className="divide-y divide-line">
          {referred.map((row, index) => (
            <li key={`${row.first_name}-${row.joined_at}-${index}`} className="flex items-center justify-between gap-2 py-2 text-sm">
              <span className="text-ink">{row.first_name}</span>
              <span className="flex items-center gap-2">
                <span className="font-semibold tabular-nums text-ink">{money(row.earned_bdt)}</span>
                <Badge variant={getFieldAgentStatusMeta(row.status).variant}>{t(`referrals.status.${row.status}`)}</Badge>
              </span>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  )
}

const Wallet = ({ t, digits, language, wallet, agent, payouts, onPayoutChanged }) => {
  if (wallet.status === 'missing') return null
  if (wallet.status === 'loading') {
    return (
      <p className="ui-card p-5 text-sm text-muted" role="status">
        {t('loading')}
      </p>
    )
  }
  if (wallet.status === 'error') {
    return (
      <InlineAlert variant="danger" action={{ label: t('retry'), onClick: () => void wallet.reload() }}>
        {t('loadFailed')}
      </InlineAlert>
    )
  }

  const { balances = {}, entries = [], unlock_commission_bdt: perUnlock = 0, hold_hours: holdHours = 0 } = wallet.data || {}
  const money = (value) => digits(formatTaka(value))
  const when = (value) => new Date(value).toLocaleDateString(language === 'bn' ? 'bn-BD' : 'en-GB', { day: 'numeric', month: 'short' })
  // An unknown ledger kind reads as an adjustment rather than leaking a copy key.
  const kindLabel = (kind) => {
    const key = `wallet.kinds.${kind}`
    const label = t(key)
    return label && label !== key ? label : t('wallet.kinds.adjustment')
  }

  return (
    <section className="ui-card space-y-4 p-5" aria-labelledby="agent-wallet-title">
      <h2 id="agent-wallet-title" className="text-lg font-semibold text-ink">
        {t('wallet.title')}
      </h2>
      {/* Payable is the number that matters: large, with pending and paid as its quieter context. */}
      <dl className="grid grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)] items-end gap-4">
        <div>
          <dt className="text-sm font-medium text-muted">{t('wallet.payable')}</dt>
          <dd className={`mt-1 text-4xl font-bold tabular-nums tracking-tight ${Number(balances.payable) < 0 ? 'text-danger' : 'text-ink'}`}>
            {money(balances.payable)}
          </dd>
          {Number(balances.payable) > 0 ? (
            <p className="mt-2 inline-flex items-center gap-1.5 rounded-[var(--radius-pill)] bg-marigold-soft px-2.5 py-0.5 text-caption font-semibold text-marigold-700">
              {t('home.payableNow')}
            </p>
          ) : null}
        </div>
        <div className="space-y-2 border-s border-line ps-4">
          {[
            ['pending', balances.pending],
            ['paid', balances.paid],
          ].map(([key, value]) => (
            <div key={key}>
              <dt className="text-caption text-muted">{t(`wallet.${key}`)}</dt>
              <dd className={`text-lg font-bold tabular-nums ${Number(value) < 0 ? 'text-danger' : 'text-ink'}`}>{money(value)}</dd>
            </div>
          ))}
        </div>
      </dl>
      <p className="ui-help">
        {Number(perUnlock) > 0 ? `${t('wallet.perUnlock', { amount: money(perUnlock) })} ` : ''}
        {t('wallet.holdHelp', { hours: digits(holdHours) })}
      </p>
      {Number(balances.requested) > 0 ? <p className="text-sm text-ink">{t('wallet.requested', { amount: money(balances.requested) })}</p> : null}
      {Number(balances.payable) < 0 ? <InlineAlert variant="warning">{t('wallet.negative')}</InlineAlert> : null}

      <Payouts t={t} digits={digits} language={language} agent={agent} balances={balances} payouts={payouts} onChanged={onPayoutChanged} />

      <div>
        <h3 className="text-sm font-semibold text-ink">{t('wallet.recent')}</h3>
        {entries.length ? (
          <ul className="mt-2 divide-y divide-line">
            {entries.map((entry) => {
              const state = getLedgerEntryState(entry)
              return (
                <li key={entry.id} className="flex items-center justify-between gap-2 py-2 text-sm">
                  <div className="min-w-0">
                    <p className="text-ink">{kindLabel(entry.kind)}</p>
                    <p className="truncate text-caption text-muted">
                      {digits(when(entry.created_at))}
                      {entry.property_id_number ? ` · ${entry.property_id_number}` : ''}
                      {entry.area ? ` · ${entry.area}` : ''}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <span className={`font-semibold tabular-nums ${state === 'void' ? 'text-muted line-through' : 'text-ink'}`}>{money(entry.amount_bdt)}</span>
                    <Badge variant={LEDGER_STATE_META[state].variant}>{t(`wallet.states.${state}`)}</Badge>
                  </div>
                </li>
              )
            })}
          </ul>
        ) : (
          <p className="mt-2 text-sm text-muted">{t('wallet.empty')}</p>
        )}
      </div>
    </section>
  )
}

const Listings = ({ t, digits, listings }) => {
  if (listings.status === 'missing') return null
  const rows = Array.isArray(listings.data) ? listings.data : []
  const money = (value) => digits(formatTaka(value))

  return (
    <section className="ui-card space-y-4 p-5" aria-labelledby="agent-listings-title">
      <div>
        <h2 id="agent-listings-title" className="text-lg font-semibold text-ink">
          {t('listings.title')}
        </h2>
        <p className="mt-1 text-sm text-muted">{t('listings.help', { photos: digits(FIELD_AGENT_MIN_PHOTOS) })}</p>
      </div>
      <Button variant="primary" size="lg" fullWidth icon={<FiPlus />} href={buildPageHref('addproperty')}>
        {t('listings.add')}
      </Button>

      {listings.status === 'loading' ? (
        <p className="text-sm text-muted" role="status">
          {t('loading')}
        </p>
      ) : listings.status === 'error' ? (
        <InlineAlert variant="danger" action={{ label: t('retry'), onClick: () => void listings.reload() }}>
          {t('loadFailed')}
        </InlineAlert>
      ) : rows.length === 0 ? (
        <p className="text-sm text-muted">{t('listings.empty')}</p>
      ) : (
        <ul className="divide-y divide-line">
          {rows.map((listing) => {
            const meta = getAgentListingStatusMeta(listing.status)
            return (
              <li key={listing.id} className="space-y-1 py-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="font-mono text-sm font-semibold text-ink">{listing.property_id_number}</p>
                  <Badge variant={meta.variant}>{t(`listings.status.${listing.status}`)}</Badge>
                </div>
                <p className="text-sm text-ink">
                  {[listing.category, listing.property_type].filter(Boolean).join(' · ')} · {[listing.area, listing.state_district].filter(Boolean).join(', ')}
                </p>
                <p className="text-caption text-muted">
                  {t('listings.photos', { count: digits(listing.photo_count) })}
                  {listing.status === 'approved' ? ` · ${t('listings.unlocks', { count: digits(listing.unlocks) })} · ${t('listings.earned', { amount: money(listing.earned_bdt) })}` : ''}
                </p>
                {listing.status === 'pending' && listing.photo_count < FIELD_AGENT_MIN_PHOTOS ? (
                  <p className="text-caption text-danger">{t('listings.needPhotos', { photos: digits(FIELD_AGENT_MIN_PHOTOS) })}</p>
                ) : null}
                {listing.status === 'rejected' ? (
                  <div className="space-y-2">
                    {listing.reject_reason ? (
                      <p className="text-sm text-danger">
                        <span className="font-semibold">{t('status.rejectedReason')}</span> {listing.reject_reason}
                      </p>
                    ) : null}
                    <Button variant="secondary" size="sm" href={buildEditPropertyHref(listing.id)}>
                      {t('listings.fix')}
                    </Button>
                  </div>
                ) : null}
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}

/**
 * The leads hero: how many jobs the agent holds, printed in the cover's gold on teal,
 * with the next action inside the band. Red only when a held job is about to expire.
 */
const LeadsHero = ({ t, digits, agent, leads }) => {
  const { pool, active, done, full } = summarizeAgentLeads(leads.data)
  const ready = leads.status === 'ready'
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30000)
    return () => window.clearInterval(timer)
  }, [])
  const urgent = active
    .filter((lead) => lead.status === 'claimed')
    .map((lead) => minutesLeft(lead.respond_by, now))
    .filter((left) => left !== null && left <= 30)
    .sort((a, b) => a - b)[0]

  const action = !ready
    ? null
    : active.length
      ? { href: '#agent-leads-mine', label: t('home.goToLeads') }
      : pool.length && !full
        ? { href: '#agent-leads-pool', label: t('home.claimFromPool') }
        : null

  return (
    <section className="ui-band p-5" aria-labelledby="agent-home-title">
      <div className="flex items-start justify-between gap-3">
        <h1 id="agent-home-title" className="text-lg font-bold text-white">
          {t('home.welcome', { name: agent.full_name })}
        </h1>
        <span className="inline-flex shrink-0 items-center gap-1 rounded-[var(--radius-pill)] bg-white/10 px-2.5 py-1 text-caption font-medium text-white">
          <FiCheckCircle className="text-gold-300" aria-hidden="true" />
          {t('home.approved')}
        </span>
      </div>

      <div className="mt-5 grid grid-cols-[minmax(0,1fr)_auto] items-end gap-4" aria-live="polite">
        <div>
          <p className="ui-band-figure text-6xl">{ready ? digits(active.length) : '–'}</p>
          <p className="mt-2 text-base font-semibold text-white">{t('home.openLeads')}</p>
        </div>
        <dl className="ui-band-rule grid grid-cols-2 gap-4 border-s ps-4 text-right">
          <div>
            <dt className="ui-band-muted text-caption">{t('home.poolCount')}</dt>
            <dd className="text-2xl font-bold tabular-nums text-white">{ready ? digits(pool.length) : '–'}</dd>
          </div>
          <div>
            <dt className="ui-band-muted text-caption">{t('home.doneCount')}</dt>
            <dd className="text-2xl font-bold tabular-nums text-white">{ready ? digits(done.length) : '–'}</dd>
          </div>
        </dl>
      </div>

      {urgent !== undefined ? (
        <p className={`${urgent <= 0 ? 'ui-flag-red' : 'ui-flag-gold'} mt-4 !text-sm`} role="status">
          <FiAlertTriangle aria-hidden="true" />
          {t('home.respondSoon', { minutes: digits(Math.max(urgent, 0)) })}
        </p>
      ) : null}

      {action ? (
        <a href={action.href} className="ui-btn ui-btn-lg ui-btn-gold mt-5 min-h-12 w-full">
          {action.label}
          <FiArrowDown aria-hidden="true" />
        </a>
      ) : (
        <p className="ui-band-muted mt-4 text-sm" role="status">
          {leads.status === 'loading' ? t('home.leadsLoading') : leads.status === 'error' ? t('loadFailed') : t('home.noLeads')}
        </p>
      )}

      {agent.balance_frozen ? (
        <p className="ui-flag-red mt-4 !text-sm">
          <FiAlertTriangle aria-hidden="true" />
          {t('status.frozen')}
        </p>
      ) : null}
    </section>
  )
}

/** Trust and strikes as two compact chips; red when the account is at risk. */
const Standing = ({ t, digits, agent }) => {
  const trust = getTrustBand(agent.trust_score)
  const trustRisk = trust.key === 'low' || trust.key === 'warning'
  const strikeRisk = Number(agent.strikes) > 0
  const chip = (risk) =>
    `rounded-[var(--radius-card)] border p-3 ${risk ? 'border-danger/40 bg-danger-soft' : 'border-line bg-surface'}`

  return (
    <section className="grid grid-cols-2 gap-3" aria-label={`${t('home.trust')}, ${t('home.strikes')}`}>
      <div className={chip(trustRisk)}>
        <h2 className="text-caption font-medium text-muted">{t('home.trust')}</h2>
        <p className={`text-2xl font-bold tabular-nums ${trustRisk ? 'text-danger' : 'text-ink'}`}>
          {digits(agent.trust_score)}
          <span className="text-sm font-normal text-muted"> / {digits(100)}</span>
        </p>
        {trust.key === 'warning' ? <p className="mt-1 text-caption font-semibold text-danger">{t('home.trustWarning')}</p> : null}
        <details className="mt-1">
          <summary className="inline-flex min-h-8 cursor-pointer list-none items-center gap-1 text-caption font-medium text-brand">
            <FiInfo aria-hidden="true" />
            {t('home.trustHow')}
          </summary>
          <p className="ui-help mt-1">{t('home.trustHelp')}</p>
        </details>
      </div>
      <div className={chip(strikeRisk)}>
        <h2 className="text-caption font-medium text-muted">{t('home.strikes')}</h2>
        <p className={`text-2xl font-bold tabular-nums ${strikeRisk ? 'text-danger' : 'text-ink'}`}>
          {t('home.strikesValue', { count: digits(agent.strikes), limit: digits(FIELD_AGENT_STRIKE_LIMIT) })}
        </p>
        <p className="ui-help mt-1">{t('home.strikesHelp', { limit: digits(FIELD_AGENT_STRIKE_LIMIT) })}</p>
      </div>
    </section>
  )
}

/** An approved agent's home: jobs first, then money, then listings and their own standing. */
const AgentHome = ({ t, digits, language, agent }) => {
  const [copied, setCopied] = useState(false)
  const leads = useAgentLeads()
  const wallet = useResource(getMyAgentWallet)
  const listings = useResource(getMyAgentListings)
  const payouts = useResource(getMyAgentPayouts)
  const referrals = useResource(getMyAgentReferrals)
  const areaLabel = (area) => formatArea(area, { wholeDistrict: (district) => t('form.allOf', { district }) })

  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(`${REFERRAL_LINK_BASE}${agent.agent_code}`)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 2500)
    } catch {
      // Clipboard blocked: the code is on screen and can be typed.
    }
  }

  // Phones: one column in the order the day runs (jobs, money, standing, lists).
  // Desktop: work on the left, money and standing in a side column. `contents` lets the
  // phone order stay as it was while each column is its own stack from 1024px up.
  return (
    <div className="flex flex-col gap-4 lg:grid lg:grid-cols-[minmax(0,1fr)_24rem] lg:items-start lg:gap-6">
      <div className="contents lg:flex lg:min-w-0 lg:flex-col lg:gap-4">
        <div className="order-1 empty:hidden">
          {leads.status === 'missing' ? (
            <section className="ui-band p-5">
              <h1 className="text-lg font-bold text-white">{t('home.welcome', { name: agent.full_name })}</h1>
              <p className="ui-band-muted mt-1 text-sm">{t('home.approved')}</p>
            </section>
          ) : (
            <LeadsHero t={t} digits={digits} agent={agent} leads={leads} />
          )}

        </div>
        <div className="order-4 empty:hidden">
          <AgentLeads t={t} digits={digits} leads={leads} onEarned={() => void wallet.reload()} />
        </div>
        <div className="order-5 empty:hidden">
          <Listings t={t} digits={digits} listings={listings} />
        </div>
        <div className="order-6 empty:hidden">
          <AgentAds t={t} digits={digits} language={language} />
        </div>
      </div>
      <div className="contents lg:flex lg:min-w-0 lg:flex-col lg:gap-4">
        <div className="order-2 empty:hidden">
          <Wallet
            t={t}
            digits={digits}
            language={language}
            wallet={wallet}
            agent={agent}
            payouts={payouts}
            onPayoutChanged={() => {
              void wallet.reload()
              void payouts.reload()
            }}
          />
        </div>
        <div className="order-3 empty:hidden">
          <Standing t={t} digits={digits} agent={agent} />
        </div>
        <div className="order-7 empty:hidden">
          <section className="ui-card space-y-3 p-5" aria-labelledby="agent-code-title">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 id="agent-code-title" className="text-sm font-semibold text-ink">{t('home.codeTitle')}</h2>
                <p className="mt-1 inline-block rounded-[var(--radius-chip)] bg-brand-soft px-2.5 py-1 font-mono text-lg font-bold tracking-widest text-brand">
                  {agent.agent_code}
                </p>
              </div>
              <Button variant="secondary" icon={copied ? <FiCheckCircle /> : <FiCopy />} onClick={() => void copyLink()}>
                <span aria-live="polite">{copied ? t('home.copied') : t('home.copy')}</span>
              </Button>
            </div>
            <p className="ui-help">{t('home.codeHelp')}</p>
            <Referrals t={t} digits={digits} referrals={referrals} />
          </section>

        </div>
        <div className="order-8 empty:hidden">
          <section className="ui-card space-y-3 p-5">
            <div>
              <h2 className="text-sm font-semibold text-ink">{t('home.areas')}</h2>
              <ul className="mt-2 flex flex-wrap gap-2">
                {(agent.areas || []).map((area) => (
                  <li key={`${area.district}|${area.upazila}`}>
                    <Badge variant="neutral">{areaLabel(area)}</Badge>
                  </li>
                ))}
              </ul>
            </div>
            <div>
              <h2 className="text-sm font-semibold text-ink">{t('home.payout')}</h2>
              <p className="mt-1 text-sm tabular-nums text-ink">
                {getPayoutMethodLabel(agent.payout_method)} · {maskDigits(agent.payout_number)}
              </p>
            </div>
          </section>
        </div>
      </div>
    </div>
  )
}

export default AgentHome
