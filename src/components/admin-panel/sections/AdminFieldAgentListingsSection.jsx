'use client'

import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { FiAlertTriangle, FiCheck, FiExternalLink, FiHome, FiImage, FiRefreshCw, FiX } from 'react-icons/fi'
import {
  FIELD_AGENT_LISTINGS_DOMAIN,
  listFieldAgentListingPhotos,
  listFieldAgentListings,
  markFieldAgentListingFake,
  reviewFieldAgentListing,
} from '../../../services/admin/fieldAgents'
import {
  FIELD_AGENT_MIN_PHOTOS,
  FIELD_AGENT_STRIKE_LIMIT,
  LISTING_WARNING_LABELS,
  formatTaka,
  getAgentListingStatusMeta,
  getListingWarnings,
  isWaitingOverdue,
} from '../../../lib/fieldAgents'
import { PERMISSIONS } from '../../../lib/adminPermissions'
import { buildAdminEditPropertyHref } from '../../../lib/routePaths'
import { useAdminPermissions } from '../../../contexts/AdminAccessContext'
import { useShellHeader } from '../../panel/PanelShellContext'
import { useAdminList } from '../hooks/useAdminList'
import { useAdminMutation } from '../hooks/useAdminMutation'
import { useDeferredApproval } from '../hooks/useDeferredApproval'
import NotSetUpNotice from '../NotSetUpNotice'
import Badge from '../../ui/Badge'
import Button from '../../ui/Button'
import DataTable from '../../ui/DataTable'
import Dialog from '../../ui/Dialog'
import EmptyState from '../../ui/EmptyState'
import FilterBar from '../../ui/FilterBar'
import KeyValueList from '../../ui/KeyValueList'
import Pagination from '../../ui/Pagination'
import ReasonDialog from '../../ui/ReasonDialog'
import Tabs from '../../ui/Tabs'

const formatDate = (value) => (value ? new Date(value).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '—')

const TABS = [
  { key: 'pending', label: 'To review' },
  { key: 'approved', label: 'Live' },
  { key: 'rejected', label: 'Rejected' },
  { key: '', label: 'All' },
]

const REJECT_PRESETS = [
  { value: `Add at least ${FIELD_AGENT_MIN_PHOTOS} clear photos of the home.`, label: 'Too few photos' },
  { value: 'Set the map pin on the exact location of the home.', label: 'No map pin' },
  { value: 'This home is already listed on NewTolet.', label: 'Duplicate listing' },
  { value: 'The owner number could not be reached. Check the number and submit again.', label: 'Owner unreachable' },
  { value: 'The details do not match the photos. Correct them and submit again.', label: 'Details do not match' },
]

const placeOf = (listing) => [listing.sub_area, listing.area, listing.state_district].filter(Boolean).join(', ')
const kindOf = (listing) => [listing.category, listing.property_type].filter(Boolean).join(' · ')
const rentOf = (listing) => (listing.rent_amount_bdt ? formatTaka(listing.rent_amount_bdt) : listing.is_rent_negotiable ? 'Negotiable' : '—')

/** The three checks a reviewer makes, as badges. */
const Checks = ({ listing }) => {
  const warnings = getListingWarnings(listing)
  if (!warnings.length) return <Badge variant="success">Photos, pin and owner number look fine</Badge>
  return (
    <>
      {warnings.map((warning) => (
        <Badge key={warning} variant="warning" icon={<FiAlertTriangle aria-hidden="true" />}>
          {warning === 'duplicate' ? `${LISTING_WARNING_LABELS.duplicate} (${listing.duplicate_phone_count})` : LISTING_WARNING_LABELS[warning]}
        </Badge>
      ))}
    </>
  )
}

/**
 * Everything needed to decide on one agent listing without leaving the queue:
 * every photo, the facts, the checks, and the three decisions.
 */
const ListingPreviewDialog = ({ listing, photos, photosState, onClose, canModerate, canMarkFake, onApprove, onReject, onFake }) => {
  if (!listing) return null
  const meta = getAgentListingStatusMeta(listing.status)
  const actions = []
  if (canModerate && listing.status !== 'approved') {
    actions.push(
      <Button key="approve" variant="primary" icon={<FiCheck />} onClick={() => onApprove(listing)}>
        Approve
      </Button>
    )
  }
  if (canModerate && listing.status !== 'rejected') {
    actions.push(
      <Button key="reject" variant="danger-outline" icon={<FiX />} onClick={() => onReject(listing)}>
        Reject
      </Button>
    )
  }
  if (canMarkFake) {
    actions.push(
      <Button key="fake" variant="ghost" icon={<FiAlertTriangle />} onClick={() => onFake(listing)}>
        Mark fake
      </Button>
    )
  }

  return (
    <Dialog
      open
      onClose={onClose}
      size="xl"
      title={`Listing ${listing.property_id_number}`}
      description={`${kindOf(listing)} · ${placeOf(listing)} · submitted ${formatDate(listing.created_at)}`}
      footer={actions.length ? <div className="flex flex-wrap justify-end gap-2">{actions}</div> : null}
    >
      <div className="space-y-5">
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant={meta.variant}>{meta.label}</Badge>
          <Checks listing={listing} />
        </div>

        <section aria-label="Photos">
          {photosState === 'loading' ? (
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
              {[0, 1, 2].map((key) => (
                <div key={key} className="aspect-[4/3] animate-pulse rounded-[var(--radius-input)] bg-canvas" aria-hidden="true" />
              ))}
            </div>
          ) : photos.length ? (
            <ul className="grid grid-cols-2 gap-2 sm:grid-cols-3">
              {photos.map((url, index) => (
                <li key={url}>
                  <a href={url} target="_blank" rel="noreferrer" className="block overflow-hidden rounded-[var(--radius-input)] border border-line" aria-label={`Open photo ${index + 1} of ${photos.length} in a new tab`}>
                    <img src={url} alt={`Photo ${index + 1} of listing ${listing.property_id_number}`} className="aspect-[4/3] w-full object-cover" loading="lazy" />
                  </a>
                </li>
              ))}
            </ul>
          ) : (
            <p className="ui-note ui-note-warning text-sm">
              {photosState === 'error' ? 'The photos could not be loaded. Open the listing in Properties to see them.' : 'This listing has no photos.'}
            </p>
          )}
        </section>

        <KeyValueList
          columns={2}
          items={[
            { label: 'Rent', value: rentOf(listing) },
            { label: 'Owner number', value: listing.contact_number },
            { label: 'Map pin', value: listing.has_map_pin ? 'Set' : 'Missing' },
            { label: 'Photos', value: `${listing.photo_count} (at least ${FIELD_AGENT_MIN_PHOTOS} expected)` },
            { label: 'Agent', value: `${listing.agent_name} (${listing.agent_code}) · ${listing.agent_phone}` },
            { label: 'Agent strikes', value: `${listing.agent_strikes} of ${FIELD_AGENT_STRIKE_LIMIT}` },
            ...(listing.status === 'approved' ? [{ label: 'Earned so far', value: `${formatTaka(listing.earned_bdt)} from ${listing.unlocks} unlock${listing.unlocks === 1 ? '' : 's'}` }] : []),
            ...(listing.status === 'rejected' && listing.moderation_reason ? [{ label: 'Rejection reason', value: listing.moderation_reason }] : []),
          ]}
        />

        <a href={buildAdminEditPropertyHref(listing.id)} className="inline-flex items-center gap-1 text-sm font-semibold text-brand hover:underline">
          Open the full listing in Properties
          <FiExternalLink aria-hidden="true" />
        </a>
      </div>
    </Dialog>
  )
}

/**
 * Listings submitted by field agents (prd-field-agents.md, section 4.2). An
 * agent listing always waits here for an admin, even when auto-approve is on.
 * Approve and reject use the same function as the Properties tab; "Fake" also
 * takes back what the listing earned and gives the agent a strike.
 */
const AdminFieldAgentListingsSection = () => {
  const { hasPermission } = useAdminPermissions()
  const canModerate = hasPermission(PERMISSIONS.PROPERTIES_MODERATE)
  const canMarkFake = canModerate && hasPermission(PERMISSIONS.AGENTS_MANAGE)
  const list = useAdminList({ domain: FIELD_AGENT_LISTINGS_DOMAIN, fetcher: listFieldAgentListings, initialFilters: { status: 'pending' } })

  // { kind: 'reject' | 'fake', listing }
  const [pending, setPending] = useState(null)
  const [previewId, setPreviewId] = useState(null)
  const [photos, setPhotos] = useState({ state: 'loading', byListing: {} })

  // Photos for the rows on screen, in one request: a listing is never approved unseen.
  const idsKey = list.items.map((listing) => listing.id).join(',')
  useEffect(() => {
    if (!idsKey) return undefined
    const controller = new AbortController()
    void listFieldAgentListingPhotos(idsKey.split(','), { signal: controller.signal }).then((result) => {
      if (controller.signal.aborted) return
      setPhotos(result.error ? { state: 'error', byListing: {} } : { state: 'ready', byListing: result.data })
    })
    return () => controller.abort()
  }, [idsKey])

  const refresh = useCallback(() => void list.refresh(), [list])

  // Approval waits five seconds behind an Undo, exactly as in the Properties tab.
  const approval = useDeferredApproval({
    commit: useCallback(
      async (ids) => {
        const result = await reviewFieldAgentListing(ids[0], { approve: true })
        refresh()
        return result
      },
      [refresh]
    ),
    labelOf: (listing) => `listing ${listing?.property_id_number}`,
  })

  const mutation = useAdminMutation(
    (propertyId, kind, reason = null) => {
      if (kind === 'fake') return markFieldAgentListingFake(propertyId, reason)
      return reviewFieldAgentListing(propertyId, { approve: false, reason })
    },
    {
      successMessage: (_result, _id, kind) => (kind === 'fake' ? 'Marked fake: listing rejected, strike given' : 'Listing rejected'),
      errorMessage: 'The listing could not be updated',
      invalidate: [FIELD_AGENT_LISTINGS_DOMAIN],
      onSuccess: () => {
        setPending(null)
        refresh()
      },
    }
  )

  const approve = useCallback(
    (listing) => {
      setPreviewId(null)
      approval.approve(listing)
    },
    [approval]
  )
  const ask = useCallback((kind, listing) => {
    setPreviewId(null)
    setPending({ kind, listing })
  }, [])

  const headerActions = useMemo(
    () => (
      <Button variant="secondary" icon={<FiRefreshCw />} onClick={refresh} busy={list.isRefreshing} busyLabel="Refreshing…">
        Refresh
      </Button>
    ),
    [list.isRefreshing, refresh]
  )
  useShellHeader({ actions: headerActions })

  const columns = useMemo(
    () => [
      {
        key: 'created_at',
        header: 'Listing',
        sortable: true,
        render: (listing) => {
          const first = photos.byListing[listing.id]?.[0]
          return (
            <div className="flex min-w-0 items-center gap-3">
              <button
                type="button"
                onClick={() => setPreviewId(listing.id)}
                className="relative h-14 w-20 shrink-0 overflow-hidden rounded-[var(--radius-chip)] border border-line bg-canvas"
                aria-label={`Preview listing ${listing.property_id_number} with its ${listing.photo_count} photos`}
              >
                {first ? (
                  <img src={first} alt="" className="h-full w-full object-cover" loading="lazy" />
                ) : (
                  <span className="flex h-full w-full items-center justify-center text-subtle">
                    <FiImage aria-hidden="true" />
                  </span>
                )}
              </button>
              <div className="min-w-0">
                <button type="button" className="ui-id-ticket cursor-pointer hover:underline" onClick={() => setPreviewId(listing.id)}>
                  {listing.property_id_number}
                </button>
                <p className="mt-1 text-sm text-ink">{kindOf(listing)}</p>
                <p className="text-caption text-muted">
                  {placeOf(listing)} · {formatDate(listing.created_at)}
                </p>
              </div>
            </div>
          )
        },
      },
      {
        key: 'rent_amount_bdt',
        header: 'Rent',
        sortable: true,
        align: 'right',
        hideBelow: 'lg',
        hideOnCard: true,
        render: (listing) => <span className="tabular-nums text-ink">{rentOf(listing)}</span>,
      },
      {
        key: 'agent',
        header: 'Agent',
        render: (listing) => (
          <div className="min-w-0">
            <p className="font-medium text-ink">{listing.agent_name}</p>
            <p className="whitespace-nowrap text-caption tabular-nums text-muted">
              {listing.agent_phone} · <span className="font-mono">{listing.agent_code}</span>
            </p>
            {listing.agent_status !== 'approved' ? <Badge variant="danger">Agent {listing.agent_status}</Badge> : null}
            {listing.agent_strikes > 0 ? (
              <Badge variant="danger">
                {listing.agent_strikes} of {FIELD_AGENT_STRIKE_LIMIT} strikes
              </Badge>
            ) : null}
          </div>
        ),
      },
      {
        key: 'checks',
        header: 'Checks',
        render: (listing) => (
          <div className="flex flex-col items-start gap-1">
            <span className="whitespace-nowrap text-caption tabular-nums text-muted">
              {listing.photo_count} photo{listing.photo_count === 1 ? '' : 's'} · owner {listing.contact_number}
            </span>
            <Checks listing={listing} />
          </div>
        ),
      },
      {
        key: 'status',
        header: 'Status',
        sortable: true,
        render: (listing) => {
          const meta = getAgentListingStatusMeta(listing.status)
          return (
            <div className="flex max-w-[14rem] flex-col items-start gap-1">
              <Badge variant={meta.variant}>{meta.label}</Badge>
              {listing.status === 'pending' && isWaitingOverdue(listing.created_at) ? (
                <span className="ui-flag-red whitespace-nowrap">
                  <FiAlertTriangle aria-hidden="true" />
                  Waiting over 24h
                </span>
              ) : null}
              {listing.status === 'rejected' && listing.moderation_reason ? (
                <span className="text-caption text-muted" title={listing.moderation_reason}>
                  {listing.moderation_reason.length > 60 ? `${listing.moderation_reason.slice(0, 60)}…` : listing.moderation_reason}
                </span>
              ) : null}
              {listing.status === 'approved' && !listing.is_active ? <span className="text-caption text-muted">Hidden by the agent</span> : null}
            </div>
          )
        },
      },
      {
        key: 'earned_bdt',
        header: 'Earned',
        sortable: true,
        align: 'right',
        hideBelow: 'lg',
        hideOnCard: true,
        render: (listing) => (
          <div>
            <span className="font-semibold tabular-nums text-ink">{formatTaka(listing.earned_bdt)}</span>
            <p className="whitespace-nowrap text-caption text-muted">
              {listing.unlocks} unlock{listing.unlocks === 1 ? '' : 's'}
            </p>
          </div>
        ),
      },
    ],
    [photos.byListing]
  )

  const { filters } = list
  const missingSchema = list.error?.code === 'MISSING_TABLE' || list.error?.code === 'MISSING_COLUMN'
  const isFake = pending?.kind === 'fake'
  // A listing approved a moment ago stays out of sight while its Undo is open.
  const rows = useMemo(() => list.items.filter((listing) => !approval.heldIds.has(listing.id)), [list.items, approval.heldIds])
  const preview = previewId ? list.items.find((listing) => listing.id === previewId) || null : null

  return (
    <div className="space-y-4">
      <Tabs tabs={TABS} value={filters.status ?? ''} onChange={(key) => list.setFilter('status', key)} ariaLabel="Listing status" />

      <FilterBar
        search={{ value: list.search, onChange: list.setSearch, label: 'Search agent listings', placeholder: 'Property ID, area, owner number, agent name, code or phone…' }}
        filters={[]}
        resultCount={list.status === 'loading' ? null : list.totalCount}
        resultLabel="listings"
      />

      {missingSchema ? (
        <NotSetUpNotice what="Agent listings" migration="supabase/migrations/20261211090000_field_agent_listings.sql" />
      ) : (
        <>
          <DataTable
            caption="Agent listings"
            columns={columns}
            rows={rows}
            loading={list.isLoading}
            error={list.status === 'error' || list.status === 'permission-denied' ? list.error : null}
            onRetry={list.retry}
            empty={
              list.search ? (
                <EmptyState title="No listings match" description="Try clearing the search." />
              ) : filters.status === 'pending' ? (
                <EmptyState icon={<FiHome />} title="Nothing to review" description="Listings submitted by approved field agents wait here until an admin approves them." />
              ) : (
                <EmptyState icon={<FiHome />} title="No listings here" description="Try another tab." />
              )
            }
            rowActions={(listing) => (
              <>
                <Button size="sm" variant="secondary" onClick={() => setPreviewId(listing.id)} aria-label={`Preview listing ${listing.property_id_number}`}>
                  {canModerate && listing.status === 'pending' ? 'Review' : 'Preview'}
                </Button>
                {canModerate && listing.status !== 'rejected' ? (
                  <Button size="sm" variant="danger-outline" icon={<FiX />} onClick={() => ask('reject', listing)} aria-label={`Reject listing ${listing.property_id_number}`}>
                    Reject
                  </Button>
                ) : null}
              </>
            )}
            sort={{ key: list.sort.column, direction: list.sort.dir }}
            onSortChange={(next) => list.setSort({ column: next.key, dir: next.direction })}
            getRowLabel={(listing) => `listing ${listing.property_id_number} by ${listing.agent_name}`}
          />
          <Pagination page={list.page} pageSize={list.pageSize} total={list.totalCount} onPageChange={list.setPage} onPageSizeChange={list.setPageSize} />
        </>
      )}

      <ListingPreviewDialog
        listing={pending ? null : preview}
        photos={preview ? photos.byListing[preview.id] || [] : []}
        photosState={photos.state}
        onClose={() => setPreviewId(null)}
        canModerate={canModerate}
        canMarkFake={canMarkFake}
        onApprove={approve}
        onReject={(listing) => ask('reject', listing)}
        onFake={(listing) => ask('fake', listing)}
      />

      <ReasonDialog
        open={Boolean(pending)}
        onClose={() => setPending(null)}
        onConfirm={({ reason }) => void mutation.run(pending.listing.id, pending.kind, reason)}
        decision="reject"
        title={pending ? (isFake ? `Mark listing ${pending.listing.property_id_number} as fake?` : `Reject listing ${pending.listing.property_id_number}?`) : ''}
        description={
          pending
            ? isFake
              ? `The listing is rejected, the ${formatTaka(pending.listing.earned_bdt)} it earned is taken back, and ${pending.listing.agent_name} gets strike ${Math.min(pending.listing.agent_strikes + 1, FIELD_AGENT_STRIKE_LIMIT)} of ${FIELD_AGENT_STRIKE_LIMIT}${pending.listing.agent_strikes + 1 >= FIELD_AGENT_STRIKE_LIMIT ? ', which suspends the agent and freezes the balance' : ''}. Use this only for invented or stolen listings; for an honest mistake, reject instead.`
              : 'The agent sees this reason in the portal and can correct the listing and submit it again. No strike is given.'
            : null
        }
        subject={pending ? `${pending.listing.agent_name} · ${[pending.listing.area, pending.listing.state_district].filter(Boolean).join(', ')}` : null}
        reasonRequired
        reasonOptions={isFake ? null : REJECT_PRESETS}
        reasonHelp={isFake ? 'Kept in the agent history and the audit log. The agent sees the listing as rejected with this reason.' : 'Shown to the agent. Say exactly what to fix.'}
        showNote={false}
        confirmLabel={isFake ? 'Mark fake and give strike' : 'Reject listing'}
        busy={mutation.busy}
        error={mutation.error}
      />
    </div>
  )
}

export default AdminFieldAgentListingsSection
