'use client'

import { useCallback, useEffect, useState } from 'react'
import { ADMIN_CACHE_EVENT } from '../../../services/admin/adminCache'

/**
 * A section's own counts (for its tabs and totals strip). Reloads when
 * `refreshToken` changes and after any admin change in one of `domains`.
 * Returns { data, loading, failed }: `data` stays null until a read succeeds, so a
 * failed read never shows as zero.
 */
export const useSectionCounts = (fetcher, { domains = [], refreshToken = 0 } = {}) => {
  const [state, setState] = useState({ data: null, loading: true, failed: false })
  const domainKey = domains.join('|')

  const load = useCallback(async () => {
    const result = await fetcher()
    setState((current) => (result.error ? { data: current.data, loading: false, failed: true } : { data: result.data, loading: false, failed: false }))
  }, [fetcher])

  useEffect(() => {
    void load()
    const watched = domainKey ? domainKey.split('|') : []
    const onInvalidate = (event) => {
      if (!event.detail?.domain || watched.includes(event.detail.domain)) void load()
    }
    window.addEventListener(ADMIN_CACHE_EVENT, onInvalidate)
    return () => window.removeEventListener(ADMIN_CACHE_EVENT, onInvalidate)
  }, [load, refreshToken, domainKey])

  return state
}

export default useSectionCounts
