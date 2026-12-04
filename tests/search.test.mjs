import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import { correctPlaceWord, createLocationIndex, lookupPlace, resolveQuery, suggestPlace } from '../src/lib/search/locationIndex.js'
import { buildSearchPlan, districtCondition, quote } from '../src/lib/search/queryPlan.js'
import { DISTRICT_STORED_SPELLINGS } from '../src/lib/search/aliases.js'
import { editDistance, isPunctuationOnly, normalizeQuery, placeKey } from '../src/lib/search/normalize.js'
import { parseAmenityList, parsePageNumber } from '../src/lib/search/filterOptions.js'

const bundle = JSON.parse(readFileSync(new URL('../src/thetolet_locations_bundle.json', import.meta.url), 'utf8'))
const index = createLocationIndex(bundle)
const plan = (filters) => buildSearchPlan({ category: 'All', propertyType: 'All', ...filters }, index)

test('normalisation strips punctuation, keeps Bangla, converts Bangla digits', () => {
  assert.equal(normalizeQuery('  Mirpur-10, Dhaka!! '), 'mirpur 10 dhaka')
  assert.equal(normalizeQuery('মিরপুর ১০'), 'মিরপুর 10')
  assert.equal(isPunctuationOnly('!!!'), true)
  assert.equal(isPunctuationOnly(''), false)
  assert.equal(placeKey('Bashundhara R.A'), placeKey('Bashundhara R/A'))
  assert.equal(placeKey('Chawk Bazar'), placeKey('Chawkbazar'))
  assert.equal(editDistance('mirpr', 'mirpur'), 1)
})

test("'!!!' matches nothing (empty state, no request)", () => {
  assert.equal(plan({ search: '!!!' }).empty, true)
})

test('city names mean the district, not the whole division', () => {
  for (const city of ['Sylhet', 'Chattogram', 'Dhaka']) {
    const result = plan({ search: city })
    assert.equal(result.place.type, 'district', city)
  }
  // Rows saved under the division are kept only when their area is not another district.
  assert.match(plan({ search: 'Dhaka' }).logic, /area\.not\.ilike\."Gazipur%"/)
  assert.match(plan({ search: 'Sylhet' }).logic, /area\.not\.ilike\."Habiganj%"/)
  assert.doesNotMatch(plan({ search: 'Dhaka' }).logic, /state_district\.ilike\."Gazipur%"/)
  assert.match(plan({ search: 'Chattogram' }).logic, /Chittagong%/) // stored spelling variant
})

test('the Division dropdown still covers every district in the division', () => {
  const result = plan({ division: 'Sylhet' })
  for (const district of ['Habiganj', 'Moulvibazar', 'Sunamganj', 'Sylhet']) assert.match(result.logic, new RegExp(district))
})

test('area search is tied to its district, so Uttara cannot match Chattogram', () => {
  const result = plan({ search: 'Uttara' })
  assert.equal(result.place.type, 'upazilla')
  assert.match(result.logic, /state_district\.ilike\."Dhaka%"/)
  assert.doesNotMatch(result.logic, /short_description/)
})

test('Mirpur covers both Mirpurs (Dhaka and Kushtia), each within its district', () => {
  const result = plan({ search: 'mirpur' })
  assert.match(result.logic, /Dhaka%/)
  assert.match(result.logic, /Kushtia%/)
  assert.match(result.logic, /sub_area\.ilike\."%Mirpur%"/)
})

test('Bangla and English queries produce the identical query', () => {
  assert.equal(plan({ search: 'মিরপুর' }).logic, plan({ search: 'Mirpur' }).logic)
  assert.equal(plan({ search: 'সিলেট' }).logic, plan({ search: 'Sylhet' }).logic)
  assert.equal(plan({ search: 'ঢাকা' }).logic, plan({ search: 'dhaka' }).logic)
  assert.equal(plan({ search: 'Chittagong' }).logic, plan({ search: 'চট্টগ্রাম' }).logic)
})

test('filter words become filters: "family flat in mirpur with lift"', () => {
  const result = plan({ search: 'family flat in mirpur with lift' })
  assert.equal(result.category, 'Family')
  assert.equal(result.propertyType, 'Apartment')
  assert.deepEqual(result.amenities, [['Lift']])
  assert.equal(result.place.name, 'Mirpur')
  assert.doesNotMatch(result.logic, /%family%|%flat%|%with%/)
})

test('free text without a place searches text columns, every word required', () => {
  const result = plan({ search: 'rooftop garden' })
  assert.equal(result.place, null)
  assert.match(result.logic, /^and\(or\(.*%rooftop%.*\),or\(.*%garden%.*\)\)$/)
})

test('misspelling suggests the right place', () => {
  assert.equal(suggestPlace(index, 'mirpr'), 'Mirpur')
  assert.equal(suggestPlace(index, 'dhanmondy'), 'Dhanmondi')
  assert.equal(plan({ search: 'Mirpr' }).suggestion, 'Mirpur')
  assert.equal(suggestPlace(index, 'xyzq'), '')
})

test('price range excludes negotiable unless asked; include adds an OR branch', () => {
  assert.equal(plan({ minPrice: '5000', maxPrice: '10000' }).logic, '')
  const included = plan({ minPrice: '5000', maxPrice: '10000', includeNegotiable: true }).logic
  assert.match(included, /rent_amount_bdt\.gte\.5000/)
  assert.match(included, /is_rent_negotiable\.is\.true/)
})

test('values are quoted so commas/dots/quotes cannot break the filter tree', () => {
  assert.equal(quote('Bashundhara R.A'), '"Bashundhara R.A"')
  assert.equal(quote('a"b'), '"a\\"b"')
  assert.match(districtCondition("Cox's Bazar"), /"Cox's Bazar%"/)
})

test('resolveQuery keeps numbers with the place as free text', () => {
  const resolved = resolveQuery(index, 'mirpur 10')
  assert.ok(resolved.place)
  assert.ok(['subArea', 'upazilla'].includes(resolved.place.type))
})

test('filter parsing helpers', () => {
  assert.deepEqual(parseAmenityList('gas,LIFT,unknown,gas'), ['lift', 'gas'])
  assert.equal(parsePageNumber('3'), 3)
  assert.equal(parsePageNumber('-1'), 1)
  assert.equal(parsePageNumber('abc'), 1)
})

test('neighbourhood hints search inside their district (Bashundhara, বসুন্ধরা)', () => {
  const english = plan({ search: 'Bashundhara' })
  assert.equal(english.place.type, 'subArea')
  assert.match(english.logic, /state_district\.ilike\."Dhaka%"/)
  assert.equal(plan({ search: 'বসুন্ধরা' }).logic, english.logic)
})


// ---- Spelling correction and the 64 districts ----

const DISTRICTS = bundle.divisions.flatMap((division) => division.districts.map((district) => district.name))
const districtOf = (search, options) => {
  const result = buildSearchPlan({ category: 'All', propertyType: 'All', search }, index, options)
  return result.place?.type === 'district' ? result.place.name : ''
}

/** Dropped letter (never the first), doubled letter, two neighbouring letters swapped. */
const misspellings = (name) => {
  const word = name.toLowerCase().replace(/[^a-z]/g, '')
  const out = new Set()
  for (let i = 1; i < word.length; i += 1) out.add(word.slice(0, i) + word.slice(i + 1))
  for (let i = 0; i < word.length; i += 1) out.add(word.slice(0, i + 1) + word[i] + word.slice(i + 1))
  for (let i = 1; i < word.length - 1; i += 1) out.add(word.slice(0, i) + word[i + 1] + word[i] + word.slice(i + 2))
  out.delete(word)
  return [...out]
}

test('the bundle has 64 districts and each one resolves by its own name', () => {
  assert.equal(DISTRICTS.length, 64)
  for (const district of DISTRICTS) assert.equal(districtOf(district), district, district)
})

test('every stored spelling of a district resolves to it (Chittagong, Bogra, Jashore, ...)', () => {
  for (const [district, spellings] of Object.entries(DISTRICT_STORED_SPELLINGS)) {
    // "Nawabganj" alone is also an upazila in Dhaka and Dinajpur, so it is not forced to a district.
    for (const spelling of spellings.filter((entry) => entry !== 'Nawabganj')) assert.equal(districtOf(spelling), district, spelling)
  }
})

test('a misspelled district is corrected to that district, for all 64', () => {
  let checked = 0
  for (const district of DISTRICTS) {
    for (const typo of misspellings(district)) {
      if (typo.length < 4) continue // too short to correct safely ("fni")
      if (lookupPlace(index, typo)) continue // the typo is itself a real place name
      assert.equal(districtOf(typo), district, `${typo} -> ${district}`)
      checked += 1
    }
  }
  assert.ok(checked > 1300, `only ${checked} misspellings checked`)
})

test('typed examples: Dhka, Daka, DHA KAKA, Chitagong, ডাকা', () => {
  for (const typed of ['Dhka', 'Daka', 'Dhakka', 'Dhaak', 'DHA KAKA', 'ডাকা']) assert.equal(districtOf(typed), 'Dhaka', typed)
  assert.equal(districtOf('Chitagong'), 'Chattogram')
  assert.equal(districtOf('Comila'), 'Comilla')
  assert.equal(districtOf('Sylet'), 'Sylhet')
  const result = plan({ search: 'Dhka' })
  assert.deepEqual(result.corrected, { from: 'Dhka', to: 'Dhaka' })
  assert.equal(result.logic, plan({ search: 'Dhaka' }).logic)
})

test('a typo next to other words is corrected and the other words are kept', () => {
  const withArea = plan({ search: 'dhka mirpur' })
  assert.equal(withArea.place.name, 'Dhaka')
  assert.match(withArea.logic, /%mirpur%/)
  const withFilters = plan({ search: 'family flat dhka' })
  assert.equal(withFilters.category, 'Family')
  assert.equal(withFilters.propertyType, 'Apartment')
  assert.equal(withFilters.corrected.to, 'family flat Dhaka')
})

test('exact=1 searches the words as typed', () => {
  const result = plan({ search: 'Dhka', exact: '1' })
  assert.equal(result.corrected, null)
  assert.equal(result.place, null)
  assert.match(result.logic, /%dhka%/)
})

test('area typos are suggested first and applied only on the zero-result retry', () => {
  const first = plan({ search: 'Uttra' })
  assert.equal(first.corrected, null)
  assert.equal(first.suggestion, 'Uttara')
  const retry = buildSearchPlan({ category: 'All', propertyType: 'All', search: 'Uttra' }, index, { correctAreas: true })
  assert.equal(retry.place.name, 'Uttara')
  assert.deepEqual(retry.corrected, { from: 'Uttra', to: 'Uttara' })
})

test('ordinary words are left alone', () => {
  for (const word of ['rooftop', 'garden', 'sadar', 'bazar', 'road', 'north', 'market', 'balcony', 'school', 'college', 'furnished', 'negotiable', 'security']) {
    assert.equal(correctPlaceWord(index, word), null, word)
  }
  assert.equal(plan({ search: 'rajshahi sadar' }).corrected, null)
})

test('with the canonical columns, districts and divisions match exactly', () => {
  const canonical = (filters) => buildSearchPlan({ category: 'All', propertyType: 'All', ...filters }, index, { canonical: true }).logic
  assert.equal(canonical({ search: 'Jessore' }), 'search_district.eq."Jessore"')
  assert.equal(canonical({ search: 'jashore' }), 'search_district.eq."Jessore"')
  assert.equal(canonical({ search: 'Jesore' }), 'search_district.eq."Jessore"')
  assert.equal(canonical({ district: "Cox's Bazar" }), 'search_district.eq."Cox\'s Bazar"')
  assert.equal(canonical({ division: 'Khulna' }), 'search_division.eq."Khulna"')
  assert.equal(canonical({ search: 'Uttara' }), 'and(search_district.eq."Dhaka",or(area.ilike."%Uttara%",sub_area.ilike."%Uttara%"))')
  assert.doesNotMatch(canonical({ search: 'Rajshahi' }), /state_district/)
})

test('without the canonical columns, a district also finds rows saved under its division', () => {
  const jessore = plan({ search: 'Jessore' }).logic
  assert.match(jessore, /state_district\.ilike\."Jessore%"/)
  assert.match(jessore, /and\(state_district\.ilike\."Khulna%",or\(area\.ilike\."Jessore%",area\.ilike\."Jashore%"\)\)/)
  const khulna = plan({ search: 'Khulna' }).logic
  assert.match(khulna, /area\.not\.ilike\."Jashore%"/)
  assert.match(khulna, /area\.not\.ilike\."Kushtia%"/)
})
