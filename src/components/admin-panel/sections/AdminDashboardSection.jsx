'use client'

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  getDashboardStats,
  getDailyListingReport,
  getDailySubmitterWiseListingReport,
} from '../../../services/adminService'
import { Link } from 'react-router-dom'
import { FiAlertTriangle, FiArrowUpRight } from 'react-icons/fi'
import Skeleton from '../../ui/Skeleton'
import { buildPageHref } from '../../../lib/routePaths'
import { useAdminPermissions } from '../../../contexts/AdminAccessContext'
import { PERMISSIONS } from '../../../lib/adminPermissions'

const REPORT_FILTER_PRESETS = {
  last7: 'last7',
  month: 'month',
  custom: 'custom',
}

const EMPTY_SUBMITTER_LISTING_REPORT = {
  days: 7,
  submitters: [],
  dailyRows: [],
  todayCountsBySubmitterId: {},
  todayTotal: 0,
  totalsBySubmitterId: {},
  grandTotal: 0,
}

const DAY_IN_MS = 86400000
const MAX_LISTING_REPORT_DAYS = 90

const formatInputDateValue = (value) => {
  const date = value instanceof Date ? value : new Date(value)

  if (Number.isNaN(date.getTime())) {
    return ''
  }

  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

const createLast7Range = () => {
  const endDate = new Date()
  const startDate = new Date()
  startDate.setDate(endDate.getDate() - 6)

  return {
    startDate: formatInputDateValue(startDate),
    endDate: formatInputDateValue(endDate),
  }
}

const createCurrentMonthRange = () => {
  const endDate = new Date()
  const startDate = new Date(endDate.getFullYear(), endDate.getMonth(), 1)

  return {
    startDate: formatInputDateValue(startDate),
    endDate: formatInputDateValue(endDate),
  }
}

const parseReportInputDate = (value) => {
  if (!value) {
    return null
  }

  const date = new Date(`${value}T00:00:00`)
  return Number.isNaN(date.getTime()) ? null : date
}

const getInclusiveReportDays = (startDate, endDate) => {
  const start = parseReportInputDate(startDate)
  const end = parseReportInputDate(endDate)

  if (!start || !end || start.getTime() > end.getTime()) {
    return 0
  }

  return Math.floor((end.getTime() - start.getTime()) / DAY_IN_MS) + 1
}

const buildReportFilterRange = (filter) => {
  if (filter?.preset === REPORT_FILTER_PRESETS.month) {
    return createCurrentMonthRange()
  }

  if (filter?.preset === REPORT_FILTER_PRESETS.custom) {
    return {
      startDate: filter.startDate || '',
      endDate: filter.endDate || '',
    }
  }

  return createLast7Range()
}

const formatRangeDateLabel = (value) => {
  if (!value) {
    return ''
  }

  const date = new Date(`${value}T00:00:00`)
  if (Number.isNaN(date.getTime())) {
    return ''
  }

  return date.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  })
}

const buildReportRangeLabel = (filter, startDate, endDate) => {
  if (filter?.preset === REPORT_FILTER_PRESETS.month) {
    return 'This Month'
  }

  if (filter?.preset === REPORT_FILTER_PRESETS.custom) {
    const startLabel = formatRangeDateLabel(startDate)
    const endLabel = formatRangeDateLabel(endDate)

    if (!startLabel || !endLabel) {
      return 'Custom Range'
    }

    return `${startLabel} - ${endLabel}`
  }

  return 'Last 7 Days'
}

const numberFormat = new Intl.NumberFormat('en-US')
const fmt = (value) => (value === null || value === undefined ? '—' : numberFormat.format(value))
const adminTabHref = (tab) => buildPageHref('admin', { tab })

/*
  One queue in the "Needs action now" band: the count in the cover's gold, the queue name,
  and a red flag when part of it has waited past 24h. The whole cell opens the queue.
*/
const QueueCell = ({ tab, label, value, overdue = 0, overdueLabel = 'over 24h', calmLabel = 'All within 24h' }) => {
  // Keep the arrow on the last word so it never wraps onto a line of its own.
  const words = String(label).split(' ')
  const lastWord = words.pop()
  return (
  <Link
    to={adminTabHref(tab)}
    className="ui-band-cell group"
    aria-label={`${label}: ${fmt(value)}${overdue > 0 ? `, ${overdue} ${overdueLabel}` : ''}. Open queue`}
  >
    {/* A count that could not be read prints a dash in white: gold is for a real number. */}
    <span className={`block text-5xl ${value === null || value === undefined ? 'font-bold tabular-nums text-white/70' : 'ui-band-figure'}`}>{fmt(value)}</span>
    <span className="mt-3 block text-sm font-semibold text-white">
      {words.length ? `${words.join(' ')} ` : ''}
      <span className="whitespace-nowrap">
        {lastWord}
        <FiArrowUpRight className="ms-1 inline-block align-[-2px] opacity-60 transition group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:opacity-100" aria-hidden="true" />
      </span>
    </span>
    {overdue > 0 ? (
      <span className="ui-flag-red mt-2 whitespace-nowrap">
        <FiAlertTriangle aria-hidden="true" />
        {fmt(overdue)} {overdueLabel}
      </span>
    ) : (
      <span className="ui-band-muted mt-2 block text-caption">
        {value === null || value === undefined ? 'Not counted' : value > 0 ? calmLabel : 'Queue clear'}
      </span>
    )}
  </Link>
  )
}

const TotalCell = ({ label, value, meta }) => (
  <div className="px-3 py-4 sm:px-5">
    <p className="text-caption font-medium text-muted">{label}</p>
    <p className="mt-1 text-2xl font-bold tabular-nums tracking-tight text-ink">{fmt(value)}</p>
    {meta ? <p className="text-caption text-subtle">{meta}</p> : null}
  </div>
)

const AdminDashboardSection = () => {
  const { hasPermission } = useAdminPermissions()
  const [loading, setLoading] = useState(true)
  // True when the last read of the counts failed outright: the band then says so
  // instead of printing zeros that would read as "every queue is clear".
  const [statsFailed, setStatsFailed] = useState(false)
  const [stats, setStats] = useState({
    totalUsers: 0,
    activeUsers: 0,
    totalProperties: 0,
    pendingProperties: null,
    totalOrders: 0,
    totalFeedback: 0,
    pendingFeedback: null,
    awaitingPayments: null,
    customerOrdersAttention: null,
  })
  const [todaysListingCount, setTodaysListingCount] = useState(0)
  const [listingReport, setListingReport] = useState({
    days: 7,
    dailyCounts: [],
    totalNewListings: 0,
    todaysNewListings: 0,
  })
  const [submitterListingReport, setSubmitterListingReport] = useState(EMPTY_SUBMITTER_LISTING_REPORT)
  const [reportFilter, setReportFilter] = useState(() => ({
    preset: REPORT_FILTER_PRESETS.last7,
    ...createLast7Range(),
  }))
  const [reportErrorMessage, setReportErrorMessage] = useState('')
  const isMountedRef = useRef(true)

  const activeReportRange = useMemo(() => buildReportFilterRange(reportFilter), [reportFilter])
  const reportRangeLabel = useMemo(
    () =>
      buildReportRangeLabel(
        reportFilter,
        listingReport.startDate || activeReportRange.startDate,
        listingReport.endDate || activeReportRange.endDate
      ),
    [activeReportRange.endDate, activeReportRange.startDate, listingReport.endDate, listingReport.startDate, reportFilter]
  )
  const reportRangeDescription = useMemo(() => {
    const startLabel = formatRangeDateLabel(listingReport.startDate || activeReportRange.startDate)
    const endLabel = formatRangeDateLabel(listingReport.endDate || activeReportRange.endDate)

    if (!startLabel || !endLabel) {
      return 'New property listings for the selected range'
    }

    return `New property listings created from ${startLabel} to ${endLabel}`
  }, [activeReportRange.endDate, activeReportRange.startDate, listingReport.endDate, listingReport.startDate])

  const dashboardSubmitters = useMemo(() => {
    return [...(submitterListingReport.submitters || [])].sort((left, right) => {
      const rightTodayCount = submitterListingReport.todayCountsBySubmitterId?.[right.id] || 0
      const leftTodayCount = submitterListingReport.todayCountsBySubmitterId?.[left.id] || 0

      if (rightTodayCount !== leftTodayCount) {
        return rightTodayCount - leftTodayCount
      }

      return (left.name || '').localeCompare(right.name || '')
    })
  }, [submitterListingReport])

  const submittersWithListingsToday = dashboardSubmitters.filter(
    (submitter) => (submitterListingReport.todayCountsBySubmitterId?.[submitter.id] || 0) > 0
  )

  const loadDashboardStats = useCallback(async (rangeOverride = buildReportFilterRange(reportFilter)) => {
    setLoading(true)

    const [
      { data, error },
      { data: todayReportData, error: todayReportError },
      { data: reportData, error: reportError },
      { data: submitterReportData, error: submitterReportError },
    ] = await Promise.all([
      getDashboardStats(),
      getDailyListingReport(1),
      getDailyListingReport(rangeOverride),
      getDailySubmitterWiseListingReport(rangeOverride),
    ])

    if (!isMountedRef.current) {
      return
    }

    if (!error && data) {
      setStats(data)
      setStatsFailed(false)
    } else {
      setStatsFailed(true)
    }

    if (!todayReportError && todayReportData) {
      setTodaysListingCount(todayReportData.todaysNewListings || 0)
    }

    if (!reportError && reportData) {
      setListingReport(reportData)
    }

    if (!submitterReportError && submitterReportData) {
      setSubmitterListingReport(submitterReportData)
    }

    const reportErrors = [todayReportError, reportError, submitterReportError].filter(Boolean)
    setReportErrorMessage(
      reportErrors.length > 0
        ? 'Listing report could not be loaded. Check admin access and try again.'
        : ''
    )
    setLoading(false)
  }, [reportFilter])

  useEffect(() => {
    isMountedRef.current = true

    return () => {
      isMountedRef.current = false
    }
  }, [])

  useEffect(() => {
    if (reportFilter.preset !== REPORT_FILTER_PRESETS.custom) {
      void loadDashboardStats(buildReportFilterRange(reportFilter))
    }
  }, [loadDashboardStats, reportFilter])

  const handleReportPresetChange = (preset) => {
    if (preset === REPORT_FILTER_PRESETS.month) {
      setReportFilter({
        preset,
        ...createCurrentMonthRange(),
      })
      return
    }

    if (preset === REPORT_FILTER_PRESETS.custom) {
      setReportFilter((current) => ({
        preset,
        startDate: current.startDate || createCurrentMonthRange().startDate,
        endDate: current.endDate || formatInputDateValue(new Date()),
      }))
      return
    }

    setReportFilter({
      preset: REPORT_FILTER_PRESETS.last7,
      ...createLast7Range(),
    })
  }

  const handleApplyCustomReportRange = () => {
    const nextRange = buildReportFilterRange({
      ...reportFilter,
      preset: REPORT_FILTER_PRESETS.custom,
    })

    if (!nextRange.startDate || !nextRange.endDate) {
      setReportErrorMessage('Select both start and end dates to view a custom report range.')
      return
    }

    if (nextRange.startDate > nextRange.endDate) {
      setReportErrorMessage('Start date cannot be after end date.')
      return
    }

    if (getInclusiveReportDays(nextRange.startDate, nextRange.endDate) > MAX_LISTING_REPORT_DAYS) {
      setReportErrorMessage(`Listing reports can be filtered up to ${MAX_LISTING_REPORT_DAYS} days.`)
      return
    }

    void loadDashboardStats(nextRange)
  }

  // The agent queues appear only for admins who can open them, and only once the
  // field agent tables exist on this database.
  const showAgentQueues = !stats.agentQueuesMissing && hasPermission(PERMISSIONS.AGENTS_VIEW)
  const showLeadQueue = !stats.agentQueuesMissing && hasPermission(PERMISSIONS.ORDERS_MANAGE)
  const bandCounts = [
    ...(showAgentQueues ? [stats.agentApplications, stats.agentListings, stats.agentPayouts] : []),
    ...(showLeadQueue ? [stats.agentLeadsToPlace] : []),
    stats.pendingProperties,
    stats.customerOrdersAttention,
    stats.awaitingPayments,
  ]
  const uncounted = bandCounts.filter((value) => value === null || value === undefined).length
  const countsUnavailable = statsFailed || uncounted === bandCounts.length
  const queueTotal = bandCounts.reduce((sum, value) => sum + (value || 0), 0)
  const overdueTotal =
    (stats.pendingPropertiesOverdue || 0) +
    (stats.customerOrdersOverdue || 0) +
    (showAgentQueues ? (stats.agentApplicationsOverdue || 0) + (stats.agentListingsOverdue || 0) + (stats.agentPayoutsOverdue || 0) : 0) +
    (showLeadQueue ? stats.agentLeadsToPlaceOverdue || 0 : 0)
  const listingDays = listingReport.dailyCounts || []
  const listingMax = Math.max(...listingDays.map((item) => item.count), 1)
  const listingPeak = listingDays.reduce((peak, day) => (day.count > (peak?.count ?? 0) ? day : peak), null)

  return (
    <div className="space-y-6" aria-busy={loading || undefined}>
      {/* Needs action now: the work waiting, printed the way the cover prints its offer. */}
      <section className="ui-band" aria-labelledby="admin-needs-action">
        <div className="grid xl:grid-cols-[minmax(0,1fr)_19rem]">
          <div className="p-5 sm:p-7">
            <div className="flex flex-wrap items-end justify-between gap-3">
              <div>
                <h2 id="admin-needs-action" className="text-2xl font-bold tracking-tight text-white">
                  Needs action now
                </h2>
                <p className="ui-band-muted mt-1 text-sm">
                  {loading
                    ? 'Counting the queues…'
                    : countsUnavailable
                      ? "Couldn't count the queues. This is not an all-clear."
                      : queueTotal === 0 && uncounted === 0
                        ? 'Every queue is clear.'
                        : `${fmt(queueTotal)} items across your queues${overdueTotal > 0 ? `, ${fmt(overdueTotal)} overdue` : ''}${uncounted > 0 ? `. ${fmt(uncounted)} ${uncounted === 1 ? 'queue' : 'queues'} could not be counted` : ''}.`}
                </p>
                {!loading && (countsUnavailable || uncounted > 0) ? (
                  <button type="button" className="ui-btn ui-btn-sm ui-btn-on-band mt-3" onClick={() => void loadDashboardStats()}>
                    Try again
                  </button>
                ) : null}
              </div>
              {stats.failedPayments7d > 0 ? (
                <Link to={adminTabHref('payments')} className="ui-flag-red !px-3 !py-1.5 !text-sm hover:brightness-110">
                  <FiAlertTriangle aria-hidden="true" />
                  {fmt(stats.failedPayments7d)} failed {stats.failedPayments7d === 1 ? 'payment' : 'payments'} this week
                </Link>
              ) : null}
            </div>

            {/* Cells share each row equally, so a short last row spans the width instead of leaving a hole. */}
            <div className="-mx-4 mt-5 flex flex-wrap gap-y-2 [&>*]:min-w-[50%] [&>*]:flex-1 lg:[&>*]:min-w-[25%]">
              {loading ? (
                [0, 1, 2, 3, 4, 5, 6].map((key) => (
                  <div key={key} className="px-4 py-3.5">
                    <Skeleton className="!bg-white/15 h-12 w-20" />
                    <Skeleton className="!bg-white/10 mt-3 h-4 w-28" />
                  </div>
                ))
              ) : (
                <>
                  {/* The owner's order: field agents first, then listing review, then paid orders and payments. */}
                  {showAgentQueues ? (
                    <QueueCell tab="field-agents" label="Agent applications" value={stats.agentApplications} overdue={stats.agentApplicationsOverdue} />
                  ) : null}
                  {showAgentQueues ? (
                    <QueueCell tab="agent-listings" label="Agent listings" value={stats.agentListings} overdue={stats.agentListingsOverdue} />
                  ) : null}
                  {showLeadQueue ? (
                    <QueueCell
                      tab="agent-leads"
                      label="Paid orders to place"
                      value={stats.agentLeadsToPlace}
                      overdue={stats.agentLeadsToPlaceOverdue}
                      calmLabel="Paid within 24h"
                    />
                  ) : null}
                  {showAgentQueues ? (
                    <QueueCell
                      tab="agent-payouts"
                      label="Payouts to pay"
                      value={stats.agentPayouts}
                      overdue={stats.agentPayoutsOverdue}
                      calmLabel="Requested within 24h"
                    />
                  ) : null}
                  <QueueCell
                    tab="properties"
                    label="Listings to review"
                    value={stats.pendingProperties}
                    overdue={stats.pendingPropertiesOverdue}
                  />
                  <QueueCell
                    tab="customer-orders"
                    label="Customer orders"
                    value={stats.customerOrdersAttention}
                    overdue={stats.customerOrdersOverdue}
                    overdueLabel="overdue"
                    calmLabel="Claims and follow-ups on time"
                  />
                  {/* Credit top-ups (payment_transactions); order payment claims live under Customer orders. */}
                  <QueueCell tab="payments" label="Top-ups to verify" value={stats.awaitingPayments} />
                </>
              )}
            </div>
            {/* Feedback can wait behind the queues above, so it is a line, not a cell. */}
            {!loading && stats.pendingFeedback > 0 ? (
              <p className="ui-band-muted mt-4 text-sm">
                <Link to={adminTabHref('feedback')} className="font-semibold text-white underline decoration-white/40 underline-offset-4 hover:decoration-white">
                  {fmt(stats.pendingFeedback)} feedback {stats.pendingFeedback === 1 ? 'item' : 'items'} to moderate
                </Link>
                {stats.pendingFeedbackOverdue > 0 ? `, ${fmt(stats.pendingFeedbackOverdue)} over 24h` : ''}
              </p>
            ) : null}
          </div>

          <div className="ui-band-rule border-t bg-teal-night/70 p-5 sm:p-7 xl:border-t-0 xl:border-l">
            <h3 className="text-sm font-semibold text-white">Today</h3>
            <p className="mt-3 text-5xl font-bold tabular-nums tracking-tight text-white">
              {loading ? <Skeleton className="!bg-white/15 h-12 w-16" /> : fmt(todaysListingCount)}
            </p>
            <p className="ui-band-muted mt-1 text-sm">new listings submitted</p>
            <dl className="ui-band-rule mt-5 grid grid-cols-2 gap-4 border-t pt-4">
              <div>
                <dt className="ui-band-muted text-caption">Orders, 7 days</dt>
                <dd className="text-xl font-bold tabular-nums text-white">{loading ? '…' : fmt(stats.newOrders7d)}</dd>
              </div>
              <div>
                <dt className="ui-band-muted text-caption">New users, 7 days</dt>
                <dd className="text-xl font-bold tabular-nums text-white">{loading ? '…' : fmt(stats.newUsers7d)}</dd>
              </div>
            </dl>
          </div>
        </div>
      </section>

      {/* Totals: reference numbers, deliberately quiet. */}
      <section aria-label="Platform totals" className="ui-kpi-strip grid-cols-3">
        <TotalCell label="Users" value={loading ? null : stats.totalUsers} meta={loading ? null : `${fmt(stats.activeUsers)} active · ${fmt(stats.adminUsers ?? 0)} admins`} />
        <TotalCell label="Properties" value={loading ? null : stats.totalProperties} meta={loading ? null : `${fmt(stats.approvedProperties)} live`} />
        <TotalCell label="Orders, all time" value={loading ? null : stats.totalOrders} />
      </section>

      <div>
        <section className="ui-card p-5 sm:p-6" aria-labelledby="admin-listing-report">
          <div className="flex flex-col gap-4 2xl:flex-row 2xl:items-start 2xl:justify-between">
            <div>
              <h2 id="admin-listing-report" className="text-lg font-semibold text-ink">New listings</h2>
              <p className="text-sm text-muted">{reportRangeDescription}</p>
            </div>
            <div className="flex flex-wrap gap-2" role="group" aria-label="Report range">
              {Object.values(REPORT_FILTER_PRESETS).map((preset) => (
                <button
                  key={preset}
                  type="button"
                  aria-pressed={reportFilter.preset === preset}
                  onClick={() => handleReportPresetChange(preset)}
                  className="ui-chip"
                >
                  {preset === REPORT_FILTER_PRESETS.last7
                    ? 'Last 7 days'
                    : preset === REPORT_FILTER_PRESETS.month
                      ? 'This month'
                      : 'Custom'}
                </button>
              ))}
            </div>
          </div>

          {reportFilter.preset === REPORT_FILTER_PRESETS.custom ? (
            <div className="mt-4 flex flex-col gap-3 rounded-[var(--radius-card)] bg-canvas p-4 md:flex-row md:items-end">
              <label className="flex-1">
                <span className="ui-label mb-1 block">From</span>
                <input
                  type="date"
                  value={reportFilter.startDate}
                  max={reportFilter.endDate || undefined}
                  onChange={(event) =>
                    setReportFilter((current) => ({
                      ...current,
                      preset: REPORT_FILTER_PRESETS.custom,
                      startDate: event.target.value,
                    }))
                  }
                  className="ui-field w-full"
                />
              </label>
              <label className="flex-1">
                <span className="ui-label mb-1 block">To</span>
                <input
                  type="date"
                  value={reportFilter.endDate}
                  min={reportFilter.startDate || undefined}
                  onChange={(event) =>
                    setReportFilter((current) => ({
                      ...current,
                      preset: REPORT_FILTER_PRESETS.custom,
                      endDate: event.target.value,
                    }))
                  }
                  className="ui-field w-full"
                />
              </label>
              <button type="button" onClick={handleApplyCustomReportRange} className="ui-btn ui-btn-primary">
                Apply range
              </button>
            </div>
          ) : null}

          {reportErrorMessage ? (
            <p role="alert" className="mt-4 rounded-[var(--radius-card)] bg-danger-soft px-4 py-3 text-sm font-medium text-danger">
              {reportErrorMessage}
            </p>
          ) : null}

          <div className="mt-6 flex items-baseline gap-3">
            <p className="text-4xl font-bold tabular-nums tracking-tight text-ink">{fmt(listingReport.totalNewListings)}</p>
            <p className="text-sm text-muted">
              listings in {reportRangeLabel.toLowerCase()}
              {listingPeak && listingPeak.count > 0 ? ` · busiest day ${listingPeak.label} (${fmt(listingPeak.count)})` : ''}
            </p>
          </div>

          <ol className="mt-5 space-y-2.5" aria-label="New listings per day">
            {listingDays.map((day) => {
              const width = `${Math.max((day.count / listingMax) * 100, day.count > 0 ? 6 : 0)}%`
              const isPeak = listingPeak && day.date === listingPeak.date && day.count > 0
              return (
                <li key={day.date} className="grid grid-cols-[4.5rem_minmax(0,1fr)_2.5rem] items-center gap-3">
                  <span className="text-sm text-muted">{day.label}</span>
                  <span className="h-3 overflow-hidden rounded-full bg-brand-soft">
                    <span
                      className={`block h-full rounded-full ${isPeak ? 'bg-marigold-500' : 'bg-brand'}`}
                      style={{ width }}
                    />
                  </span>
                  <span className={`text-right text-sm tabular-nums ${isPeak ? 'font-bold text-ink' : 'font-semibold text-ink'}`}>{day.count}</span>
                </li>
              )
            })}
          </ol>
        </section>

      </div>

      <section className="ui-card p-5 sm:p-6" aria-labelledby="admin-submitters">
        <div className="flex flex-col gap-3 border-b border-line pb-4 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <h2 id="admin-submitters" className="text-lg font-semibold text-ink">Listings by submitter</h2>
            <p className="text-sm text-muted">
              Who created listings today and across {reportRangeLabel.toLowerCase()}.
            </p>
          </div>
          <p className="text-sm text-muted">
            Today <span className="font-bold tabular-nums text-ink">{fmt(submitterListingReport.todayTotal || 0)}</span>
            <span className="mx-2 text-line" aria-hidden="true">|</span>
            In range <span className="font-bold tabular-nums text-ink">{fmt(submitterListingReport.grandTotal || 0)}</span>
          </p>
        </div>

        {dashboardSubmitters.length === 0 ? (
          <div className="py-10 text-center">
            <p className="text-base font-semibold text-ink">No listings from submitters yet</p>
            <p className="mt-2 text-sm text-muted">
              Nobody submitted a listing in {reportRangeLabel.toLowerCase()}. New submissions appear here as they arrive.
            </p>
          </div>
        ) : (
          <div className="mt-5 space-y-6">
            <ul className="flex flex-wrap gap-2" aria-label="Listings created today by submitter">
              {(submittersWithListingsToday.length > 0 ? submittersWithListingsToday : dashboardSubmitters).map((submitter) => {
                const today = submitterListingReport.todayCountsBySubmitterId?.[submitter.id] || 0
                return (
                  <li
                    key={submitter.id}
                    className={`inline-flex items-center gap-2 rounded-[var(--radius-pill)] border py-1.5 pl-3 pr-1.5 text-sm ${
                      today > 0 ? 'border-brand/30 bg-brand-soft text-ink' : 'border-line text-muted'
                    }`}
                  >
                    <span className="font-medium">{submitter.name}</span>
                    <span className={`inline-flex min-w-7 justify-center rounded-full px-2 py-0.5 text-caption font-bold tabular-nums ${today > 0 ? 'bg-brand text-white' : 'bg-canvas text-muted'}`}>
                      {today}
                    </span>
                  </li>
                )
              })}
            </ul>

            <div className="overflow-x-auto">
              <table className="min-w-full border-separate border-spacing-0 tabular-nums">
                <thead>
                  <tr>
                    <th className="sticky left-0 bg-surface px-4 py-3 text-left text-caption font-semibold text-muted">Day</th>
                    {dashboardSubmitters.map((submitter) => (
                      <th key={submitter.id} className="whitespace-nowrap px-4 py-3 text-right text-caption font-semibold text-muted">
                        {submitter.name}
                      </th>
                    ))}
                    <th className="px-4 py-3 text-right text-caption font-semibold text-muted">Total</th>
                  </tr>
                </thead>
                <tbody>
                  {submitterListingReport.dailyRows.map((day) => (
                    <tr key={day.date}>
                      <td className="sticky left-0 border-t border-line bg-surface px-4 py-2.5 text-sm font-medium text-ink">{day.label}</td>
                      {dashboardSubmitters.map((submitter) => {
                        const count = day.countsBySubmitterId?.[submitter.id] || 0
                        return (
                          <td
                            key={`${day.date}-${submitter.id}`}
                            className={`border-t border-line px-4 py-2.5 text-right text-sm ${count > 0 ? 'font-semibold text-ink' : 'text-subtle'}`}
                          >
                            {count}
                          </td>
                        )
                      })}
                      <td className="border-t border-line px-4 py-2.5 text-right text-sm font-semibold text-ink">{day.total || 0}</td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr>
                    <td className="sticky left-0 border-t-2 border-ink/15 bg-canvas px-4 py-3 text-sm font-semibold text-ink">Total</td>
                    {dashboardSubmitters.map((submitter) => (
                      <td key={`total-${submitter.id}`} className="border-t-2 border-ink/15 bg-canvas px-4 py-3 text-right text-sm font-bold text-ink">
                        {submitterListingReport.totalsBySubmitterId?.[submitter.id] || 0}
                      </td>
                    ))}
                    <td className="border-t-2 border-ink/15 bg-canvas px-4 py-3 text-right text-sm font-bold text-ink">
                      {submitterListingReport.grandTotal || 0}
                    </td>
                  </tr>
                </tfoot>
              </table>
            </div>
          </div>
        )}
      </section>
    </div>
  )
}

export default AdminDashboardSection
