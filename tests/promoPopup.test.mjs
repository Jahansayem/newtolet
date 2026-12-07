import test from 'node:test'
import assert from 'node:assert/strict'
import {
  DEFAULT_PROMO_POPUP,
  buildDismissRecord,
  getDismissStorageKind,
  isExternalUrl,
  isSafeCtaUrl,
  isSafeImageUrl,
  normalizePromoPopup,
  shouldShowPromo,
  toPromoPopupPatch,
  validatePromoPopupDraft,
} from '../src/lib/promoPopup.js'

const IMAGE = 'https://db.example.com/storage/v1/object/public/cover-photos/promo/promo_1.webp'
const live = (overrides = {}) => normalizePromoPopup({ enabled: true, image_url: IMAGE, cta_url: '/orderhome', version: 'v1', ...overrides })
const NOW = Date.UTC(2026, 11, 6, 10, 0, 0)
const HOUR = 60 * 60 * 1000

test('button links: site pages and https only', () => {
  for (const url of ['/orderhome', '/search?type=family', '/', 'https://play.google.com/store/apps/details?id=x']) {
    assert.equal(isSafeCtaUrl(url), true, url)
  }
  for (const url of ['', null, 'javascript:alert(1)', '//evil.com', '/\\evil.com', 'http://example.com', 'orderhome', 'https://', '/order home', 'data:text/html,x']) {
    assert.equal(isSafeCtaUrl(url), false, String(url))
  }
  assert.equal(isExternalUrl('https://example.com/a'), true)
  assert.equal(isExternalUrl('/orderhome'), false)
})

test('image addresses must be https', () => {
  assert.equal(isSafeImageUrl(IMAGE), true)
  for (const url of ['', 'http://example.com/a.png', 'javascript:alert(1)', 'data:image/png;base64,AAAA', '/a.png']) {
    assert.equal(isSafeImageUrl(url), false, url)
  }
})

test('normalize fills defaults and drops unsafe values', () => {
  assert.deepEqual(normalizePromoPopup(null), { ...DEFAULT_PROMO_POPUP })
  assert.deepEqual(normalizePromoPopup([]), { ...DEFAULT_PROMO_POPUP })
  const config = normalizePromoPopup({
    enabled: 'yes',
    title: '  Good News!  ',
    image_url: 'http://example.com/a.png',
    image_path: 'promo/a.webp',
    cta_label: 'x'.repeat(60),
    cta_url: 'javascript:alert(1)',
    frequency: 'hourly',
    extra: 'ignored',
  })
  assert.equal(config.enabled, false)
  assert.equal(config.title, 'Good News!')
  assert.equal(config.image_url, '')
  assert.equal(config.image_path, '')
  assert.equal(config.cta_label.length, 40)
  assert.equal(config.cta_url, '')
  assert.equal(config.frequency, 'session')
  assert.equal('extra' in config, false)
})

test('the save patch has no version', () => {
  const patch = toPromoPopupPatch(live({ title: 'Hello' }))
  assert.equal('version' in patch, false)
  assert.equal(patch.title, 'Hello')
  assert.equal(patch.enabled, true)
})

test('draft validation', () => {
  assert.equal(validatePromoPopupDraft({ enabled: false }), null)
  assert.equal(validatePromoPopupDraft({ enabled: true, image_url: IMAGE, cta_url: '/orderhome' }), null)
  assert.match(validatePromoPopupDraft({ enabled: true }), /image/i)
  assert.match(validatePromoPopupDraft({ image_url: IMAGE, cta_url: 'javascript:alert(1)' }), /link/i)
  assert.match(validatePromoPopupDraft({ title: 'x'.repeat(121) }), /title/i)
  assert.match(validatePromoPopupDraft({ image_url: 'http://example.com/a.png' }), /https/i)
})

test('a disabled popup or one without an image never shows', () => {
  assert.equal(shouldShowPromo(null, null, NOW), false)
  assert.equal(shouldShowPromo(live({ enabled: false }), null, NOW), false)
  assert.equal(shouldShowPromo(live({ image_url: '' }), null, NOW), false)
})

test('once per visit: hidden after dismissal, back after an admin change', () => {
  const config = live()
  assert.equal(getDismissStorageKind(config.frequency), 'session')
  assert.equal(shouldShowPromo(config, null, NOW), true)
  const dismissed = buildDismissRecord(config, NOW)
  assert.deepEqual(dismissed, { version: 'v1', at: NOW })
  assert.equal(shouldShowPromo(config, dismissed, NOW + 48 * HOUR), false)
  assert.equal(shouldShowPromo(live({ version: 'v2' }), dismissed, NOW + HOUR), true)
  assert.equal(shouldShowPromo(config, 'garbage', NOW), true)
})

test('once a day: returns after 24 hours', () => {
  const config = live({ frequency: 'daily' })
  assert.equal(getDismissStorageKind('daily'), 'local')
  const dismissed = buildDismissRecord(config, NOW)
  assert.equal(shouldShowPromo(config, dismissed, NOW + 23 * HOUR), false)
  assert.equal(shouldShowPromo(config, dismissed, NOW + 24 * HOUR), true)
  assert.equal(shouldShowPromo(config, { version: 'v1', at: 'bad' }, NOW), true)
  // A clock that moved backwards must not hide the popup forever.
  assert.equal(shouldShowPromo(config, { version: 'v1', at: NOW + 72 * HOUR }, NOW), true)
})

test('every page load ignores dismissals', () => {
  const config = live({ frequency: 'always' })
  assert.equal(getDismissStorageKind('always'), null)
  assert.equal(shouldShowPromo(config, buildDismissRecord(config, NOW), NOW), true)
})
