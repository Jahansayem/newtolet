// Promo popup: the public read (site_settings.promo_popup, readable by anyone) and the admin
// image upload. Saving the popup goes through updateSiteSettings in ./admin/settings.js.

import { supabase } from './supabaseClient'
import { normalizePromoPopup } from '../lib/promoPopup.js'

const BUCKET = 'cover-photos' // public read, admin-only write (20261024120000_storage_bucket_policies.sql)
const FOLDER = 'promo'
const MAX_UPLOAD_BYTES = 8 * 1024 * 1024
const MAX_LONG_EDGE = 1600
const MAX_OUTPUT_MB = 0.6

let pendingRequest = null

/**
 * The current popup config, or null when it cannot be read (offline, restricted, or the
 * promo_popup column is not deployed yet). Never throws: no popup is the safe fallback, and a
 * stale copy is deliberately not used so a popup an admin turned off cannot come back.
 */
export const getPromoPopup = async () => {
  if (pendingRequest) return pendingRequest
  pendingRequest = (async () => {
    try {
      const { data, error } = await supabase
        .from('site_settings')
        .select('promo_popup')
        .order('created_at', { ascending: true })
        .limit(1)
        .maybeSingle()
      if (error || !data) return null
      return normalizePromoPopup(data.promo_popup)
    } catch {
      return null
    } finally {
      pendingRequest = null
    }
  })()
  return pendingRequest
}

/** Compress to WebP and upload. Resolves to { data: { url, path }, error }. */
export const uploadPromoImage = async (file) => {
  try {
    if (!file || !String(file.type || '').startsWith('image/')) {
      return { data: null, error: new Error('Choose an image file (JPG, PNG or WebP).') }
    }
    if (file.size > MAX_UPLOAD_BYTES) {
      return { data: null, error: new Error('The image is larger than 8 MB. Choose a smaller one.') }
    }

    const imageCompression = (await import('browser-image-compression')).default
    const optimized = await imageCompression(file, {
      maxWidthOrHeight: MAX_LONG_EDGE,
      maxSizeMB: MAX_OUTPUT_MB,
      fileType: 'image/webp',
      initialQuality: 0.9,
      useWebWorker: true,
    })

    const path = `${FOLDER}/promo_${Date.now()}_${Math.random().toString(36).substring(2, 9)}.webp`
    const { error: uploadError } = await supabase.storage.from(BUCKET).upload(path, optimized, {
      cacheControl: '31536000', // file names are never reused
      upsert: false,
      contentType: 'image/webp',
    })
    if (uploadError) return { data: null, error: uploadError }

    const { data: urlData } = supabase.storage.from(BUCKET).getPublicUrl(path)
    return { data: { url: urlData.publicUrl, path }, error: null }
  } catch (error) {
    return { data: null, error: error instanceof Error ? error : new Error('The image could not be uploaded.') }
  }
}

/** Best-effort removal of an uploaded popup image that is no longer used. */
export const deletePromoImage = async (path) => {
  if (!path || !String(path).startsWith(`${FOLDER}/`)) return { error: null }
  try {
    const { error } = await supabase.storage.from(BUCKET).remove([path])
    return { error: error || null }
  } catch (error) {
    return { error }
  }
}
