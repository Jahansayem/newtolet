// Turns search filters into PostgREST filter conditions. Pure (no Supabase import) so the exact
// conditions are unit-tested; propertyCatalogService applies them to a query.
//
// All OR/AND logic is emitted as one combined tree (see `combineGroups`) because sending several
// `or=` parameters is not something every PostgREST version ANDs together.
import { DISTRICT_STORED_SPELLINGS } from './aliases.js'
import { correctQuery, lookupPlace, resolveQuery } from './locationIndex.js'
import { isPunctuationOnly, normalizeQuery, placeKey } from './normalize.js'
import { AMENITY_FILTERS, OCCUPANCY_FILTERS, parseAmenityList } from './filterOptions.js'

/** Quote a value for a PostgREST logic tree: "...", with \ and " escaped. `%` stays a wildcard. */
export const quote = (value) => `"${String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`

const ilike = (column, pattern) => `${column}.ilike.${quote(pattern)}`
const orOf = (conditions) => (conditions.length === 1 ? conditions[0] : `or(${conditions.join(',')})`)
const andOf = (conditions) => (conditions.length === 1 ? conditions[0] : `and(${conditions.join(',')})`)

const spellingsOf = (district) => [district, ...(DISTRICT_STORED_SPELLINGS[district] || [])]
const storedAs = (column, district) => spellingsOf(district).map((name) => ilike(column, `${name}%`))

/**
 * Listings in one district.
 *
 * `canonical` (the database has properties.search_district, migration 20261204090000): exact match
 * on the district the database worked out for each listing.
 *
 * Otherwise the same answer is rebuilt from the stored text. Most listings keep the DIVISION in
 * state_district and the district in area (state_district "Khulna", area "Jashore"), so:
 *   - an ordinary district also matches rows saved under its division whose area names it;
 *   - a district that shares its division's name (Dhaka, Rajshahi, ...) leaves out rows whose area
 *     names another district of that division.
 * Prefix matches cover every stored spelling and trailing spaces ("Sylhet ", "Bogra Sadar").
 * Without `index` only state_district is matched.
 */
export const districtCondition = (district, canonical = false, index = null) => {
  if (canonical) return `search_district.eq.${quote(district)}`

  const inStateDistrict = orOf(storedAs('state_district', district))
  const division = index?.districts.get(placeKey(district))?.[0]?.division
  if (!division) return inStateDistrict

  if (district === division) {
    const others = (index.districtsByDivision.get(division) || []).filter((name) => name !== district)
    return andOf([inStateDistrict, ...others.flatMap((name) => spellingsOf(name).map((spelling) => `area.not.ilike.${quote(`${spelling}%`)}`))])
  }

  return orOf([
    ...storedAs('state_district', district),
    andOf([orOf(storedAs('state_district', division)), orOf(storedAs('area', district))]),
  ])
}

const divisionCondition = (division, index, canonical) => {
  if (canonical) return `search_division.eq.${quote(division)}`
  const districts = index.districtsByDivision.get(division) || []
  return orOf([...new Set([division, ...districts])].map((name) => districtCondition(name)))
}

const nameInAreaFields = (name) => orOf([ilike('area', `%${name}%`), ilike('sub_area', `%${name}%`)])

/**
 * SQL condition for a resolved place. Area-level matches are always tied to their district, so
 * "Uttara" cannot match an address in Chattogram that mentions "Uttara Abasik".
 */
export function placeCondition(place, index, canonical = false) {
  if (!place) return ''

  if (place.type === 'district') {
    return orOf(place.entries.map((entry) => districtCondition(entry.district, canonical, index)))
  }

  if (place.type === 'division') {
    return divisionCondition(place.name, index, canonical)
  }

  if (place.type === 'upazilla') {
    return orOf(place.entries.map((entry) => andOf([districtCondition(entry.district, canonical, index), nameInAreaFields(entry.upazilla)])))
  }

  if (place.type === 'subArea') {
    return orOf(place.entries.map((entry) => andOf([districtCondition(entry.district, canonical, index), nameInAreaFields(entry.subArea)])))
  }

  // Known alias outside the bundle (e.g. Farmgate): match the area fields only.
  return nameInAreaFields(place.name)
}

const FREE_TEXT_COLUMNS = ['area', 'sub_area', 'short_description', 'category', 'property_type', 'occupancy']

/** Every word must appear in at least one text column (AND of ORs). */
export function freeTextCondition(words = []) {
  const groups = words.map((word) => {
    const columns = /^\d{5,}$/.test(word) ? [...FREE_TEXT_COLUMNS, 'property_id_number'] : FREE_TEXT_COLUMNS
    return orOf(columns.map((column) => ilike(column, `%${word}%`)))
  })
  return groups.length ? andOf(groups) : ''
}

/** One PostgREST `or` argument that ANDs all groups: `(and(g1,g2))` or `(g1)`. */
export const combineGroups = (groups = []) => {
  const present = groups.filter(Boolean)
  if (!present.length) return ''
  return present.length === 1 ? present[0] : `and(${present.join(',')})`
}

/**
 * @param {object} filters normalised search filters (search, division, district, upazilla, subArea,
 *   category, propertyType, minPrice, maxPrice, includeNegotiable, rooms, baths, amenities, occupancy, sort,
 *   exact). `exact` = search the words as typed, no spelling correction.
 * @param {object} index createLocationIndex(...) result
 * @param {{ canonical?: boolean, correctAreas?: boolean }} [options] `canonical`: match districts on
 *   properties.search_district. `correctAreas`: also correct area-level typos (used after the
 *   literal search found nothing).
 * @returns {{
 *   empty: boolean,               // query can match nothing (e.g. "!!!"): skip the request
 *   logic: string,                // value for query.or(...) wrapped in "(...)" by supabase-js, or ''
 *   category: string, propertyType: string,   // possibly derived from words like "family", "flat"
 *   amenities: string[][],        // each entry = stored values, all required
 *   occupancyValues: string[],
 *   place: object|null,
 *   suggestion: string,           // "did you mean" query text, not applied
 *   corrected: null|{from: string, to: string},  // spelling correction that WAS applied
 * }}
 */
export function buildSearchPlan(filters = {}, index, options = {}) {
  const canonical = Boolean(options.canonical)
  const groups = []
  let category = filters.category && filters.category !== 'All' ? filters.category : 'All'
  let propertyType = filters.propertyType && filters.propertyType !== 'All' ? filters.propertyType : 'All'
  const amenityKeys = new Set(parseAmenityList(filters.amenities))
  let occupancy = filters.occupancy || ''
  let place = null
  let suggestion = ''
  let corrected = null

  if (isPunctuationOnly(filters.search)) {
    return { empty: true, logic: '', category, propertyType, amenities: [], occupancyValues: [], place, suggestion, corrected }
  }

  const inDistrict = (district, condition) => (district ? andOf([districtCondition(district, canonical, index), condition]) : condition)

  // Location dropdowns (most specific wins). They are exact picks, so no free-text expansion.
  if (filters.subArea) {
    groups.push(inDistrict(filters.district, nameInAreaFields(filters.subArea)))
  } else if (filters.upazilla) {
    groups.push(inDistrict(filters.district, nameInAreaFields(filters.upazilla)))
  } else if (filters.district) {
    groups.push(districtCondition(filters.district, canonical, index))
  } else if (filters.division) {
    groups.push(divisionCondition(filters.division, index, canonical))
  }

  let normalized = normalizeQuery(filters.search)
  if (normalized) {
    if (!filters.exact) {
      const fix = correctQuery(index, normalized, { areas: Boolean(options.correctAreas) })
      if (fix.applied) {
        corrected = { from: String(filters.search).trim(), to: fix.applied }
        normalized = normalizeQuery(fix.applied)
      }
      suggestion = fix.suggestion
    }

    const resolved = resolveQuery(index, normalized)
    place = resolved.place
    if (place) groups.push(placeCondition(place, index, canonical))

    resolved.wordFilters.forEach((wordFilter) => {
      if (wordFilter.category && category === 'All') category = wordFilter.category
      if (wordFilter.propertyType && propertyType === 'All') propertyType = wordFilter.propertyType
      if (wordFilter.amenity) amenityKeys.add(wordFilter.amenity)
      if (wordFilter.occupancy && !occupancy) occupancy = wordFilter.occupancy
    })

    if (resolved.freeText.length) groups.push(freeTextCondition(resolved.freeText))
  }

  // Price: "Negotiable" listings have no comparable price, so a price range excludes them
  // unless the user asks to include price-on-request listings.
  const min = Number(filters.minPrice) || 0
  const max = Number(filters.maxPrice) || 0
  if ((min || max) && filters.includeNegotiable) {
    const range = [min ? `rent_amount_bdt.gte.${min}` : '', max ? `rent_amount_bdt.lte.${max}` : ''].filter(Boolean)
    groups.push(orOf([andOf([...range, 'is_rent_negotiable.not.is.true']), 'is_rent_negotiable.is.true']))
  }

  return {
    empty: false,
    logic: combineGroups(groups),
    category,
    propertyType,
    amenities: [...amenityKeys].map((key) => AMENITY_FILTERS[key]).filter(Boolean),
    occupancyValues: OCCUPANCY_FILTERS[occupancy] || [],
    place,
    suggestion,
    corrected,
  }
}

export { lookupPlace }
