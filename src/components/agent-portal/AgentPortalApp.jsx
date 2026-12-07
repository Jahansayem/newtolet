'use client'

import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { FiCheckCircle } from 'react-icons/fi'
import { useAuth } from '../../hooks/useAuth'
import { getMyFieldAgent } from '../../services/fieldAgentService'
import { buildPageHref } from '../../lib/routePaths'
import { formatArea, normalizeReferralCode, suspensionDaysLeft } from '../../lib/fieldAgents'
import Button from '../ui/Button'
import InlineAlert from '../ui/InlineAlert'
import AgentApplicationForm from './AgentApplicationForm'
import AgentHome from './AgentHome'
import {
  AGENT_PORTAL_DEFAULT_LANGUAGE,
  AGENT_PORTAL_LANGUAGES,
  AGENT_PORTAL_LANGUAGE_KEY,
  localizeDigits,
  translateAgentCopy,
} from './agentPortalCopy'

const AGENT_PATH = '/agent/'
const REFERRAL_STORAGE_KEY = 'newtolet-agent-referral-code'

const readStored = (key) => {
  try {
    return window.localStorage.getItem(key)
  } catch {
    return null
  }
}

const writeStored = (key, value) => {
  try {
    window.localStorage.setItem(key, value)
  } catch {
    // Private mode: the choice simply lasts for this visit.
  }
}

/** Bangla unless the agent switched; kept apart from the site-wide language. */
const usePortalLanguage = () => {
  const [language, setLanguage] = useState(AGENT_PORTAL_DEFAULT_LANGUAGE)

  useEffect(() => {
    const stored = readStored(AGENT_PORTAL_LANGUAGE_KEY)
    if (AGENT_PORTAL_LANGUAGES.includes(stored)) setLanguage(stored)
  }, [])

  const toggle = useCallback(() => {
    setLanguage((current) => {
      const next = current === 'bn' ? 'en' : 'bn'
      writeStored(AGENT_PORTAL_LANGUAGE_KEY, next)
      return next
    })
  }, [])

  return { language, toggle }
}

/**
 * A referral link is agents.newtolet.com/?ref=CODE. The code is remembered
 * across the login redirect so it can prefill the application form.
 */
const useReferralCode = () => {
  const [code, setCode] = useState('')

  useEffect(() => {
    const fromUrl = normalizeReferralCode(new URLSearchParams(window.location.search).get('ref'))
    if (fromUrl) {
      writeStored(REFERRAL_STORAGE_KEY, fromUrl)
      setCode(fromUrl)
      return
    }
    const stored = normalizeReferralCode(readStored(REFERRAL_STORAGE_KEY))
    if (stored) setCode(stored)
  }, [])

  return code
}

/** Sets the taka amounts and percentages in a line as bold figures, in either language. */
const FIGURE_PATTERN = /(৳\s?[\d০-৯,]+|[\d০-৯]+%)/
const withFigures = (line) =>
  line.split(FIGURE_PATTERN).map((part, index) =>
    index % 2 === 1 ? (
      <strong key={`${part}-${index}`} className="font-bold tabular-nums text-ink">
        {part}
      </strong>
    ) : (
      part
    )
  )

const NeedList = ({ t }) => (
  <>
    <h2 className="text-lg font-semibold text-ink">{t('intro.needTitle')}</h2>
    <ul className="mt-3 list-disc space-y-1.5 ps-5 text-sm text-ink marker:text-brand">
      {t('intro.need').map((line) => (
        <li key={line}>{line}</li>
      ))}
    </ul>
  </>
)

const Intro = ({ t }) => {
  const loginHref = buildPageHref('login', { next: AGENT_PATH })
  const registerHref = buildPageHref('registration', { next: AGENT_PATH })
  return (
    <div className="space-y-4 lg:grid lg:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)] lg:gap-8 lg:space-y-0">
      {/* The pitch is the cover: teal band, gold action. */}
      <section className="ui-band flex flex-col justify-center p-5 pb-8 sm:p-7 sm:pb-10 lg:p-10 lg:pb-14">
        <h1 className="text-balance text-2xl font-bold text-white lg:text-4xl lg:leading-tight">{t('intro.title')}</h1>
        <p className="mt-3 max-w-[38rem] text-base text-white lg:mt-4 lg:text-lg">{t('intro.lead')}</p>
        <p className="ui-band-muted mt-2 text-sm font-semibold">{t('intro.noFee')}</p>
        <div className="mt-5 flex flex-col gap-2 sm:flex-row lg:mt-8 lg:max-w-[32rem]">
          <Button variant="primary" size="lg" className="ui-btn-gold" href={loginHref} fullWidth>
            {t('intro.login')}
          </Button>
          <Button variant="secondary" size="lg" className="ui-btn-on-band" href={registerHref} fullWidth>
            {t('intro.register')}
          </Button>
        </div>
      </section>
      <div className="ui-card divide-y divide-line">
        <section className="p-5 lg:p-6">
          <h2 className="text-lg font-semibold text-ink">{t('intro.earnTitle')}</h2>
          <ul className="mt-3 space-y-2.5">
            {t('intro.earn').map((line) => (
              <li key={line} className="flex items-start gap-2.5 text-sm text-muted">
                <FiCheckCircle className="mt-0.5 shrink-0 text-brand" aria-hidden="true" />
                <span>{withFigures(line)}</span>
              </li>
            ))}
          </ul>
        </section>
        <section className="p-5 lg:p-6">
          <NeedList t={t} />
        </section>
      </div>
    </div>
  )
}

const Closed = ({ t, digits, agent }) => {
  const banned = agent.status === 'banned'
  const days = suspensionDaysLeft(agent.suspended_until)
  return (
    <section className="ui-card max-w-3xl space-y-3 p-5 lg:p-6">
      <h1 className="text-xl font-bold text-ink">{banned ? t('status.bannedTitle') : t('status.suspendedTitle')}</h1>
      {agent.status_reason ? <p className="text-sm text-ink">{t('status.reason', { reason: agent.status_reason })}</p> : null}
      {banned ? null : <p className="text-sm text-ink">{days ? t('status.suspendedUntil', { days: digits(days) }) : t('status.suspendedOpen')}</p>}
      {agent.balance_frozen ? <InlineAlert variant="warning">{t('status.frozen')}</InlineAlert> : null}
    </section>
  )
}

/**
 * agents.newtolet.com. A visitor sees what the programme is; a signed-in user
 * applies (phone code, then KYC); an applicant sees the review status; an
 * approved agent sees their earnings, listings, code and trust score (AgentHome).
 * Leads and payouts arrive in later phases of prd-field-agents.md.
 */
const AgentPortalApp = () => {
  const { user, isLoading: authLoading, handleLogout } = useAuth()
  const { language, toggle } = usePortalLanguage()
  const referralCode = useReferralCode()
  const [state, setState] = useState({ status: 'idle', agent: null, verifiedPhone: null, error: null })

  const t = useCallback((key, vars) => translateAgentCopy(language, key, vars), [language])
  const digits = useCallback((value) => localizeDigits(language, value), [language])
  const userId = user?.id || null

  const load = useCallback(async () => {
    setState((current) => ({ ...current, status: 'loading', error: null }))
    const { data, error } = await getMyFieldAgent()
    if (error) {
      setState({ status: 'error', agent: null, verifiedPhone: null, error })
      return
    }
    setState({ status: 'ready', agent: data?.agent || null, verifiedPhone: data?.verified_phone || null, error: null })
  }, [])

  useEffect(() => {
    if (userId) void load()
    else setState({ status: 'idle', agent: null, verifiedPhone: null, error: null })
  }, [userId, load])

  // The portal is Bangla first; tell assistive technology which language is on screen.
  useEffect(() => {
    const previous = document.documentElement.lang
    document.documentElement.lang = language
    return () => {
      document.documentElement.lang = previous
    }
  }, [language])

  const submittedDate = useMemo(() => {
    const value = state.agent?.submitted_at
    if (!value) return ''
    return new Date(value).toLocaleDateString(language === 'bn' ? 'bn-BD' : 'en-GB', { day: 'numeric', month: 'long', year: 'numeric' })
  }, [state.agent, language])

  const renderBody = () => {
    if (authLoading || (userId && (state.status === 'idle' || state.status === 'loading'))) {
      return (
        <p className="ui-card p-5 text-sm text-muted" role="status">
          {t('loading')}
        </p>
      )
    }
    if (!userId) return <Intro t={t} />

    if (state.status === 'error') {
      // PGRST202: the migration has not been applied to this database yet.
      const missing = state.error?.code === 'PGRST202' || /could not find the function/i.test(state.error?.message || '')
      return (
        <InlineAlert variant={missing ? 'warning' : 'danger'} action={missing ? null : { label: t('retry'), onClick: () => void load() }}>
          {missing ? t('notSetUp') : t('loadFailed')}
        </InlineAlert>
      )
    }

    const { agent } = state
    const form = (
      <AgentApplicationForm
        // A rejected application starts from a fresh form each time it is reopened.
        key={agent?.reviewed_at || 'new'}
        t={t}
        digits={digits}
        userId={userId}
        agent={agent}
        verifiedPhone={state.verifiedPhone}
        defaultReferralCode={referralCode}
        onSubmitted={(next) => setState((current) => ({ ...current, agent: next }))}
        aside={
          <section className="ui-card p-5">
            <NeedList t={t} />
          </section>
        }
      />
    )

    if (!agent) return form

    if (agent.status === 'rejected') {
      return (
        <div className="space-y-4">
          <InlineAlert variant="warning" title={t('status.rejectedTitle')}>
            {agent.status_reason ? (
              <p>
                <span className="font-semibold">{t('status.rejectedReason')}</span> {agent.status_reason}
              </p>
            ) : null}
            <p>{t('status.rejectedBody')}</p>
          </InlineAlert>
          {form}
        </div>
      )
    }

    if (agent.status === 'pending') {
      return (
        <section className="ui-card p-5 lg:grid lg:grid-cols-[minmax(0,1fr)_20rem] lg:gap-8 lg:p-7" role="status">
          <div className="space-y-2">
            <h1 className="text-xl font-bold text-ink lg:text-2xl">{t('status.pendingTitle')}</h1>
            <p className="max-w-[38rem] text-sm text-ink lg:text-base">{t('status.pendingBody')}</p>
          </div>
          <div className="mt-4 space-y-3 border-t border-line pt-4 lg:mt-0 lg:border-s lg:border-t-0 lg:ps-8 lg:pt-0">
            <p className="text-caption text-muted">{t('status.submittedOn', { date: submittedDate })}</p>
            {(agent.areas || []).length ? (
              <div>
                <h2 className="text-caption font-medium text-muted">{t('home.areas')}</h2>
                <ul className="mt-1 space-y-0.5 text-sm text-ink">
                  {agent.areas.map((area) => (
                    <li key={`${area.district}|${area.upazila}`}>{formatArea(area)}</li>
                  ))}
                </ul>
              </div>
            ) : null}
          </div>
        </section>
      )
    }

    if (agent.status === 'approved') return <AgentHome t={t} digits={digits} language={language} agent={agent} />
    return <Closed t={t} digits={digits} agent={agent} />
  }

  return (
    <div className="min-h-screen bg-canvas" lang={language}>
      {/* Navy strip, like the cover's bottom bar. */}
      <header className="ui-chrome">
        <div className="mx-auto flex max-w-2xl items-center justify-between gap-3 px-4 py-2.5 lg:max-w-6xl lg:px-8">
          <a href={AGENT_PATH} className="inline-flex min-h-11 items-center gap-2 rounded-[var(--radius-chip)]">
            <img src="/logo-on-dark.png" alt="" className="h-8 w-auto" width="89" height="32" />
            <span className="sr-only">{t('brand')}</span>
          </a>
          <div className="flex items-center gap-2">
            <Button variant="ghost" size="sm" className="ui-btn-on-band" onClick={toggle} lang={language === 'bn' ? 'en' : 'bn'}>
              {t('switchLanguage')}
            </Button>
            {userId ? (
              <Button variant="ghost" size="sm" className="!text-[#c3d6db] hover:!bg-white/10 hover:!text-white" onClick={() => void handleLogout()}>
                {t('logout')}
              </Button>
            ) : null}
          </div>
        </div>
      </header>
      <main className="mx-auto max-w-2xl px-4 py-6 lg:max-w-6xl lg:px-8 lg:py-10">{renderBody()}</main>
    </div>
  )
}

export default AgentPortalApp
