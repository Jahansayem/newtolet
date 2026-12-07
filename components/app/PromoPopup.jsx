'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { FiArrowRight } from 'react-icons/fi'
import Dialog from '../../src/components/ui/Dialog.jsx'
import { useLanguage } from '../../src/i18n/useLanguage.js'
import { getPromoPopup } from '../../src/services/promoPopupService.js'
import {
  PROMO_DISMISS_KEY,
  buildDismissRecord,
  getDismissStorageKind,
  isExternalUrl,
  shouldShowPromo,
} from '../../src/lib/promoPopup.js'

// Storage can be missing or blocked (private windows, embedded previews): every access is
// guarded, and a failure only means the popup may show again.
const getStorage = (kind) => {
  try {
    if (kind === 'local') return window.localStorage
    if (kind === 'session') return window.sessionStorage
  } catch {
    // fall through
  }
  return null
}

const readDismissed = (frequency) => {
  try {
    const raw = getStorage(getDismissStorageKind(frequency))?.getItem(PROMO_DISMISS_KEY)
    return raw ? JSON.parse(raw) : null
  } catch {
    return null
  }
}

const writeDismissed = (config) => {
  try {
    getStorage(getDismissStorageKind(config.frequency))?.setItem(PROMO_DISMISS_KEY, JSON.stringify(buildDismissRecord(config)))
  } catch {
    // ignore
  }
}

const preloadImage = (url) =>
  new Promise((resolve) => {
    const image = new window.Image()
    image.onload = () => resolve(true)
    image.onerror = () => resolve(false)
    image.src = url
  })

/** The dialog itself. The admin form renders it with `preview` so the button closes instead of navigating. */
export function PromoPopupDialog({ config, open, onClose, preview = false }) {
  const { t } = useLanguage()
  const handleCta = (event) => {
    if (preview) event.preventDefault()
    onClose?.()
  }
  if (!config?.image_url) return null

  const title = config.title || t('promo.title')
  const ctaLabel = config.cta_label || t('promo.orderNow')
  const ctaClassName = 'ui-btn ui-btn-primary'
  const ctaContent = (
    <>
      {ctaLabel}
      <FiArrowRight aria-hidden="true" />
    </>
  )

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={title}
      size="lg"
      closeLabel={t('common.close')}
      overlayClassName="backdrop-blur-sm"
      bodyClassName="bg-canvas"
      footerClassName="sm:justify-between"
      footer={
        <>
          <button type="button" className="ui-btn ui-btn-secondary" onClick={onClose}>
            {t('common.close')}
          </button>
          {config.cta_url ? (
            isExternalUrl(config.cta_url) ? (
              <a href={config.cta_url} target="_blank" rel="noopener noreferrer" className={ctaClassName} onClick={handleCta} data-autofocus>
                {ctaContent}
              </a>
            ) : (
              <Link href={config.cta_url} prefetch={false} className={ctaClassName} onClick={handleCta} data-autofocus>
                {ctaContent}
              </Link>
            )
          ) : null}
        </>
      }
    >
      <img src={config.image_url} alt={title} className="block h-auto w-full" decoding="async" />
    </Dialog>
  )
}

/** Fetches the admin-set popup and shows it once the image is ready, unless it was dismissed. */
export default function PromoPopup() {
  const [config, setConfig] = useState(null)
  const [open, setOpen] = useState(false)

  useEffect(() => {
    let active = true
    void (async () => {
      const next = await getPromoPopup()
      if (!active || !shouldShowPromo(next, readDismissed(next?.frequency))) return
      const loaded = await preloadImage(next.image_url)
      if (!active || !loaded) return
      setConfig(next)
      setOpen(true)
    })()
    return () => {
      active = false
    }
  }, [])

  const handleClose = useCallback(() => {
    setOpen(false)
    if (config) writeDismissed(config)
  }, [config])

  if (!config) return null
  return <PromoPopupDialog config={config} open={open} onClose={handleClose} />
}
