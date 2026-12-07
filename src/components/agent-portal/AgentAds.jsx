'use client'

import React, { useCallback, useEffect, useState } from 'react'
import { FiCheckCircle, FiCopy, FiShare2 } from 'react-icons/fi'
import { createAgentAdLink, getMyAgentAds } from '../../services/fieldAgentService'
import { buildPayLinkUrl } from '../../lib/paymentLinks'
import { formatTaka, getFieldAgentErrorCode } from '../../lib/fieldAgents'
import Badge from '../ui/Badge'
import Button from '../ui/Button'
import InlineAlert from '../ui/InlineAlert'

/**
 * Ads the agent can sell to home owners: one payment link per live listing.
 * The owner pays on the public pay page; the listing then stays at the top for
 * the ad's length and the agent earns the commission. Hidden until the trust
 * and ads migration is applied, and while the agent has no live listing.
 */
const AgentAds = ({ t, digits, language }) => {
  const [state, setState] = useState({ status: 'loading', data: null })
  const [busyId, setBusyId] = useState(null)
  const [copiedId, setCopiedId] = useState(null)
  const [message, setMessage] = useState(null)

  const load = useCallback(async () => {
    const { data, error } = await getMyAgentAds()
    if (error) {
      setState((current) => (current.data ? current : { status: 'hidden', data: null }))
      return
    }
    setState({ status: 'ready', data })
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const listings = state.data?.listings || []
  if (state.status !== 'ready' || listings.length === 0) return null

  const money = (value) => digits(formatTaka(value))
  const { price_bdt: price = 0, days = 0, commission_bdt: commission = 0 } = state.data
  const until = (value) => digits(new Date(value).toLocaleDateString(language === 'bn' ? 'bn-BD' : 'en-GB', { day: 'numeric', month: 'short' }))

  const create = async (listing) => {
    setBusyId(listing.id)
    setMessage(null)
    const { error } = await createAgentAdLink(listing.id)
    setBusyId(null)
    if (error) setMessage(t(`errors.${getFieldAgentErrorCode(error) || 'UNKNOWN'}`))
    void load()
  }

  const copy = async (listing) => {
    try {
      await navigator.clipboard.writeText(buildPayLinkUrl(listing.link_code))
      setCopiedId(listing.id)
      window.setTimeout(() => setCopiedId(null), 2500)
    } catch {
      // Clipboard blocked: the link is on screen and can be selected.
    }
  }

  const share = (listing) => {
    const text = t('ads.shareText', { id: listing.property_id_number, amount: money(listing.link_amount_bdt), days: digits(days), link: buildPayLinkUrl(listing.link_code) })
    window.open(`https://wa.me/?text=${encodeURIComponent(text)}`, '_blank', 'noopener,noreferrer')
  }

  return (
    <section className="ui-card space-y-4 p-5" aria-labelledby="agent-ads-title">
      <div>
        <h2 id="agent-ads-title" className="text-lg font-semibold text-ink">
          {t('ads.title')}
        </h2>
        <p className="mt-1 text-sm text-muted">{t('ads.help', { price: money(price), days: digits(days), commission: money(commission) })}</p>
      </div>

      {message ? (
        <InlineAlert variant="danger" role="alert" onDismiss={() => setMessage(null)}>
          {message}
        </InlineAlert>
      ) : null}

      <ul className="divide-y divide-line">
        {listings.map((listing) => {
          const open = listing.link_status === 'ACTIVE'
          return (
            <li key={listing.id} className="space-y-2 py-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-sm text-ink">
                  <span className="font-mono font-semibold">{listing.property_id_number}</span> · {[listing.area, listing.state_district].filter(Boolean).join(', ')}
                </p>
                {listing.ad_until ? <Badge variant="success">{t('ads.running', { date: until(listing.ad_until) })}</Badge> : null}
              </div>
              {open ? (
                <div className="space-y-2">
                  <p className="break-all rounded-[var(--radius-card)] bg-canvas p-2 font-mono text-caption text-ink">{buildPayLinkUrl(listing.link_code)}</p>
                  <div className="flex flex-wrap gap-2">
                    <Button variant="primary" size="sm" icon={<FiShare2 />} onClick={() => share(listing)}>
                      {t('ads.share')}
                    </Button>
                    <Button variant="secondary" size="sm" icon={copiedId === listing.id ? <FiCheckCircle /> : <FiCopy />} onClick={() => void copy(listing)}>
                      <span aria-live="polite">{copiedId === listing.id ? t('home.copied') : t('home.copy')}</span>
                    </Button>
                  </div>
                  <p className="ui-help">{t('ads.waiting', { amount: money(listing.link_amount_bdt) })}</p>
                </div>
              ) : (
                <Button variant="secondary" size="sm" busy={busyId === listing.id} busyLabel={t('ads.creating')} onClick={() => void create(listing)}>
                  {listing.ad_until ? t('ads.createMore') : t('ads.create')}
                </Button>
              )}
            </li>
          )
        })}
      </ul>
    </section>
  )
}

export default AgentAds
