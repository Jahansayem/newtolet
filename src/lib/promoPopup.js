// Promo popup rules shared by the visitor popup, the admin form and the tests. Pure functions
// only: no Supabase, no window. The same limits are enforced by admin_update_site_settings
// (supabase/migrations/20261206090000_promo_popup.sql); change both together.

export const PROMO_FREQUENCIES = ['session', 'daily', 'always']

export const PROMO_FREQUENCY_OPTIONS = [
  { value: 'session', label: 'Once per visit (until the browser is closed)' },
  { value: 'daily', label: 'Once a day' },
  { value: 'always', label: 'Every time a page is opened' },
]

export const PROMO_TITLE_MAX = 120
export const PROMO_CTA_LABEL_MAX = 40
export const PROMO_DEFAULT_CTA_URL = '/orderhome'
export const PROMO_DISMISS_KEY = 'newtolet:promo-dismissed'

const DAY_MS = 24 * 60 * 60 * 1000

export const DEFAULT_PROMO_POPUP = Object.freeze({
  enabled: false,
  title: '',
  image_url: '',
  image_path: '',
  cta_label: '',
  cta_url: '',
  frequency: 'session',
  version: '',
})

const text = (value) => (typeof value === 'string' ? value.trim() : '')

/** True for an https:// address on another site. */
export const isExternalUrl = (url) => /^https:\/\/[^/\s\\]/i.test(text(url)) && !/[\s\\]/.test(text(url))

/** A button link is a page on this site ("/orderhome", never "//host") or an https:// address. */
export const isSafeCtaUrl = (url) => {
  const value = text(url)
  if (!value || value.length > 500 || /[\s\\]/.test(value)) return false
  return /^\/(?!\/)/.test(value) || isExternalUrl(value)
}

export const isSafeImageUrl = (url) => {
  const value = text(url)
  return value.length <= 1000 && /^https:\/\/[^\s\\]+$/i.test(value)
}

/** Any stored value -> a complete, safe config. Unsafe links and images are dropped, not shown. */
export const normalizePromoPopup = (raw) => {
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  const imageUrl = isSafeImageUrl(source.image_url) ? text(source.image_url) : ''
  return {
    enabled: source.enabled === true,
    title: text(source.title).slice(0, PROMO_TITLE_MAX),
    image_url: imageUrl,
    image_path: imageUrl ? text(source.image_path) : '',
    cta_label: text(source.cta_label).slice(0, PROMO_CTA_LABEL_MAX),
    cta_url: isSafeCtaUrl(source.cta_url) ? text(source.cta_url) : '',
    frequency: PROMO_FREQUENCIES.includes(source.frequency) ? source.frequency : 'session',
    version: text(source.version),
  }
}

/** The fields an admin edits (no server-stamped version), for the save call and dirty checks. */
export const toPromoPopupPatch = (draft) => {
  const { version: _version, ...patch } = normalizePromoPopup(draft)
  return patch
}

/** First problem with an admin draft as a sentence, or null when it can be saved. */
export const validatePromoPopupDraft = (draft) => {
  const source = draft && typeof draft === 'object' ? draft : {}
  if (text(source.title).length > PROMO_TITLE_MAX) return `The title can be at most ${PROMO_TITLE_MAX} characters.`
  if (text(source.cta_label).length > PROMO_CTA_LABEL_MAX) return `The button text can be at most ${PROMO_CTA_LABEL_MAX} characters.`
  if (text(source.image_url) && !isSafeImageUrl(source.image_url)) return 'The image must be an https:// address.'
  if (text(source.cta_url) && !isSafeCtaUrl(source.cta_url)) return 'The button link must start with / (a page on this site) or https://.'
  if (source.enabled === true && !text(source.image_url)) return 'Add an image before turning the popup on.'
  return null
}

/** Which browser storage remembers a dismissal for this frequency; null when nothing is kept. */
export const getDismissStorageKind = (frequency) => {
  if (frequency === 'always') return null
  return frequency === 'daily' ? 'local' : 'session'
}

export const buildDismissRecord = (config, now = Date.now()) => ({ version: config?.version || '', at: now })

/**
 * Should the popup open? `dismissed` is the record read from the storage named by
 * getDismissStorageKind(config.frequency), or null.
 */
export const shouldShowPromo = (config, dismissed, now = Date.now()) => {
  if (!config || config.enabled !== true || !config.image_url) return false
  if (config.frequency === 'always') return true
  if (!dismissed || typeof dismissed !== 'object') return true
  if ((dismissed.version || '') !== (config.version || '')) return true
  if (config.frequency === 'daily') {
    const at = Number(dismissed.at)
    return !Number.isFinite(at) || now - at >= DAY_MS || at > now
  }
  return false
}
