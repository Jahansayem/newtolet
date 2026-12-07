import React from 'react'
import Skeleton from './Skeleton'

/**
 * The design system's Totals Strip: one bordered card divided into 2 to 4 cells,
 * each a label, a bold tabular figure and an optional quiet line. Secondary
 * numbers live here instead of in a row of separate cards.
 *
 * cells: [{ key?, label, value, meta? }]. `value` null or undefined prints a dash.
 */
export default function TotalsStrip({ cells = [], loading = false, error = false, ariaLabel = 'Totals', className = '' }) {
  const visible = cells.filter(Boolean)
  const columns = { 2: 'grid-cols-2', 3: 'grid-cols-3', 4: 'grid-cols-2 lg:grid-cols-4' }[visible.length] || 'grid-cols-2'
  // With four cells the strip wraps to two rows below lg; the second row needs its own top rule.
  const wrapRules = visible.length === 4 ? '[&>*:nth-child(3)]:max-lg:border-s-0 [&>*:nth-child(n+3)]:max-lg:border-t [&>*:nth-child(n+3)]:max-lg:border-line' : ''
  return (
    <section aria-label={ariaLabel} aria-busy={loading || undefined} className={`ui-kpi-strip ${columns} ${wrapRules} ${className}`.trim()}>
      {visible.map((cell) => (
        <div key={cell.key || cell.label} className="min-w-0 px-3 py-4 sm:px-5">
          <p className="text-caption font-medium text-muted">{cell.label}</p>
          {loading ? (
            <Skeleton className="mt-2 h-7 w-20" />
          ) : (
            <p className="mt-1 break-words text-2xl font-bold tabular-nums tracking-tight text-ink">{error || cell.value === null || cell.value === undefined ? '—' : cell.value}</p>
          )}
          {!loading && (error ? 'Could not be loaded' : cell.meta) ? <p className="text-caption text-subtle">{error ? 'Could not be loaded' : cell.meta}</p> : null}
        </div>
      ))}
    </section>
  )
}
