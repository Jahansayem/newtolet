// Searches the live catalogue for all 64 districts, by correct name and by misspellings, through
// the same query plan the website uses. Read-only (public anon API).
//
//   node scripts/search-district-audit.mjs
//
// Columns: `true` = listings that really are in the district (worked out from state_district +
// area the same way the database migration does); `search` = what the website search returns;
// then the result for three misspellings. Before migration 20261204090000 is applied the search
// column shows the old inaccurate counts; after it, search must equal true for every district.
import { readFileSync } from 'node:fs'
import { placeAlias } from '../src/lib/search/aliases.js'
import { createLocationIndex } from '../src/lib/search/locationIndex.js'
import { placeKey } from '../src/lib/search/normalize.js'
import { buildSearchPlan } from '../src/lib/search/queryPlan.js'

const root = new URL('..', import.meta.url)
const env = Object.fromEntries(
  readFileSync(new URL('.env.local', root), 'utf8')
    .split('\n')
    .filter((line) => /^[A-Z_]+=/.test(line))
    .map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1).trim().replace(/^["']|["']$/g, '')])
)
const baseUrl = env.NEXT_PUBLIC_SUPABASE_URL || env.VITE_SUPABASE_URL
const anonKey = env.NEXT_PUBLIC_SUPABASE_ANON_KEY || env.VITE_SUPABASE_ANON_KEY
const headers = { apikey: anonKey, Authorization: `Bearer ${anonKey}` }

const bundle = JSON.parse(readFileSync(new URL('src/thetolet_locations_bundle.json', root), 'utf8'))
const index = createLocationIndex(bundle)
const districts = bundle.divisions.flatMap((division) => division.districts.map((district) => ({ name: district.name, division: division.name })))

const visibility = 'status=eq.approved&is_active=neq.false&deleted_at=is.null'

const probe = await fetch(`${baseUrl}/rest/v1/properties?select=search_district&limit=1`, { headers })
const canonical = probe.ok
console.log(canonical ? 'Database has search_district: canonical matching.' : 'Database has NO search_district yet (migration 20261204090000 not applied): old matching.')

const searchCount = async (search) => {
  const plan = buildSearchPlan({ category: 'All', propertyType: 'All', search }, index, { canonical })
  const run = async (logic) => {
    const response = await fetch(`${baseUrl}/rest/v1/properties?select=id&${visibility}&or=(${encodeURIComponent(logic)})`, {
      method: 'HEAD',
      headers: { ...headers, Prefer: 'count=exact', Range: '0-0' },
    })
    if (!response.ok && response.status !== 206 && response.status !== 416) throw new Error(`HTTP ${response.status} for "${search}"`)
    return Number((response.headers.get('content-range') || '*/0').split('/')[1]) || 0
  }
  let count = await run(plan.logic)
  let place = plan.place
  if (count === 0) {
    const retry = buildSearchPlan({ category: 'All', propertyType: 'All', search }, index, { canonical, correctAreas: true })
    if (retry.corrected && retry.logic !== plan.logic) {
      count = await run(retry.logic)
      place = retry.place
    }
  }
  return { count, place: place ? place.name : '' }
}

// True district of each listing (mirrors public.resolve_listing_location in the migration).
const divisionByKey = new Map(bundle.divisions.map((division) => [placeKey(division.name), division.name]))
const districtByKey = new Map(districts.map((district) => [placeKey(district.name), district]))
const upazilaDistricts = new Map()
for (const division of bundle.divisions) {
  for (const district of division.districts) {
    for (const upazila of district.upazillas || []) {
      const key = placeKey(upazila.name)
      upazilaDistricts.set(key, [...(upazilaDistricts.get(key) || []), { district: district.name, division: division.name }])
    }
  }
}
const keyOf = (text) => placeKey(placeAlias(text) || text)
const trueDistrict = (row) => {
  const stateKey = keyOf(row.state_district)
  const division = divisionByKey.get(stateKey)
  if (!division) return districtByKey.get(stateKey)?.name || null
  const areaKey = keyOf(row.area)
  const named = districtByKey.get(areaKey) || districtByKey.get(areaKey.replace(/sadar$/, ''))
  if (named && named.division === division) return named.name
  const owners = [...new Set((upazilaDistricts.get(areaKey) || []).filter((entry) => entry.division === division).map((entry) => entry.district))]
  return owners.length === 1 ? owners[0] : division
}

const trueCounts = new Map()
for (let from = 0; ; from += 1000) {
  const response = await fetch(`${baseUrl}/rest/v1/properties?select=state_district,area&${visibility}&order=id`, {
    headers: { ...headers, Range: `${from}-${from + 999}` },
  })
  const page = await response.json()
  for (const row of page) {
    const district = trueDistrict(row)
    if (district) trueCounts.set(district, (trueCounts.get(district) || 0) + 1)
  }
  if (page.length < 1000) break
}

const misspell = (name) => {
  const word = name.toLowerCase().replace(/[^a-z]/g, '')
  const middle = Math.max(1, Math.floor(word.length / 2))
  return [
    word.slice(0, middle) + word.slice(middle + 1), // dropped letter
    word.slice(0, middle) + word[middle] + word.slice(middle), // doubled letter
    word.slice(0, middle - 1) + word[middle] + word[middle - 1] + word.slice(middle + 1), // swapped letters
  ]
}

const pad = (value, width) => String(value).padEnd(width)
console.log(`\n${pad('district', 17)}${pad('true', 7)}${pad('search', 8)}misspellings -> result`)
let accurate = 0
let withListings = 0
let typoTotal = 0
let typoRight = 0
const problems = []

for (const district of districts) {
  const expected = trueCounts.get(district.name) || 0
  const result = await searchCount(district.name)
  if (expected) withListings += 1
  if (result.count === expected) accurate += 1
  else problems.push(`${district.name}: search ${result.count}, true ${expected}`)

  const typoCells = []
  for (const typo of misspell(district.name)) {
    const typoResult = await searchCount(typo)
    typoTotal += 1
    const right = typoResult.count === result.count && (typoResult.place === district.name || result.count === 0)
    if (right) typoRight += 1
    else problems.push(`"${typo}" (${district.name}): got ${typoResult.count} for "${typoResult.place || 'no place'}", expected ${result.count}`)
    typoCells.push(`${typo}=${typoResult.count}${right ? '' : '!'}`)
  }
  console.log(`${pad(district.name, 17)}${pad(expected, 7)}${pad(result.count + (result.count === expected ? '' : ' !'), 8)}${typoCells.join('  ')}`)
}

console.log(`\nDistricts with listings: ${withListings} of ${districts.length}`)
console.log(`Districts where search count = true count: ${accurate} of ${districts.length}`)
console.log(`Misspellings giving the same results as the correct spelling: ${typoRight} of ${typoTotal}`)
if (problems.length) console.log(`\nDifferences:\n  ${problems.join('\n  ')}`)
