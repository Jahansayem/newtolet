// Location index over the bundle (divisions > districts > upazillas/areas > sub-areas) and the
// query resolver used by the listing search. Pure: the caller passes the bundle JSON in.
import { editDistance, normalizeQuery, placeKey } from './normalize.js'
import { areaHint, areaHintEntries, isNeverCorrected, isStopword, placeAlias, placeAliasEntries, wordFilter } from './aliases.js'

const pushTo = (map, key, value) => {
  if (!key) return
  const list = map.get(key)
  if (list) {
    if (!list.some((entry) => JSON.stringify(entry) === JSON.stringify(value))) list.push(value)
  } else {
    map.set(key, [value])
  }
}

export function createLocationIndex(locationData = {}) {
  const divisions = new Map()
  const districts = new Map()
  const upazillas = new Map()
  const subAreas = new Map()
  const districtsByDivision = new Map()
  const suggestionNames = new Map()

  for (const division of locationData.divisions || []) {
    if (!division?.name) continue
    divisions.set(placeKey(division.name), [{ division: division.name }])
    suggestionNames.set(placeKey(division.name), division.name)
    const districtNames = []

    for (const district of division.districts || []) {
      if (!district?.name) continue
      districtNames.push(district.name)
      pushTo(districts, placeKey(district.name), { district: district.name, division: division.name })
      suggestionNames.set(placeKey(district.name), district.name)

      for (const upazilla of district.upazillas || []) {
        if (!upazilla?.name || /^others?$/i.test(upazilla.name)) continue
        pushTo(upazillas, placeKey(upazilla.name), { upazilla: upazilla.name, district: district.name, division: division.name })
        suggestionNames.set(placeKey(upazilla.name), upazilla.name)

        for (const subArea of upazilla.sub_areas || []) {
          if (!subArea) continue
          pushTo(subAreas, placeKey(subArea), {
            subArea,
            upazilla: upazilla.name,
            district: district.name,
            division: division.name,
          })
        }
      }
    }

    districtsByDivision.set(division.name, districtNames)
  }

  // Typo-correction pool: comparison key -> { name, level }. Level 0 = district/division (safe to
  // correct straight away), 1 = upazilla/area, 2 = neighbourhood. Aliases and Bangla names are in
  // the pool too, so "chitagong" and "ডাকা" find their place.
  const corrections = new Map()
  const addCorrection = (key, name, level) => {
    if (!key) return
    const existing = corrections.get(key)
    if (!existing || level < existing.level) corrections.set(key, { name, level })
  }
  const levelOf = (key) => (districts.has(key) || divisions.has(key) ? 0 : upazillas.has(key) ? 1 : 2)
  for (const [key, entries] of divisions) addCorrection(key, entries[0].division, 0)
  for (const [key, entries] of districts) addCorrection(key, entries[0].district, 0)
  for (const [key, entries] of upazillas) addCorrection(key, entries[0].upazilla, 1)
  for (const [key, name] of areaHintEntries()) addCorrection(key, name, 2)
  for (const [key, english] of placeAliasEntries()) addCorrection(key, english, levelOf(placeKey(english)))

  return { divisions, districts, upazillas, subAreas, districtsByDivision, suggestionNames, corrections }
}

/**
 * Most specific meaning of one place word. When one name is both a district and its division
 * (all 8 divisions), the district wins: "Sylhet" means Sylhet district, not the whole division.
 */
export function lookupPlace(index, text) {
  const english = placeAlias(text)
  const key = placeKey(english || text)
  if (!key || key.length < 2) return null

  if (index.districts.has(key)) return { type: 'district', name: index.districts.get(key)[0].district, entries: index.districts.get(key) }
  if (index.upazillas.has(key)) return { type: 'upazilla', name: index.upazillas.get(key)[0].upazilla, entries: index.upazillas.get(key) }
  const hint = areaHint(key)
  if (hint) return { type: 'subArea', name: hint.name, entries: [{ subArea: hint.name, district: hint.district }] }
  if (index.divisions.has(key)) return { type: 'division', name: index.divisions.get(key)[0].division, entries: index.divisions.get(key) }
  if (index.subAreas.has(key)) return { type: 'subArea', name: index.subAreas.get(key)[0].subArea, entries: index.subAreas.get(key) }
  // A known alias that is not in the bundle (e.g. Farmgate) still searches by its English name.
  if (english) return { type: 'text', name: english, entries: [] }
  return null
}

/**
 * Split a normalised query into one place (longest matching word group), structured word
 * filters (family, flat, lift, ...) and the remaining free-text words.
 *
 * @returns {{ place: null | {type, name, entries}, wordFilters: object[], freeText: string[] }}
 */
export function resolveQuery(index, normalizedQuery = '') {
  const tokens = normalizedQuery.split(' ').filter(Boolean)
  const wordFilters = []
  const candidates = []

  // Pull out filter words and stopwords first so they never combine into a place name.
  tokens.forEach((token) => {
    const filter = wordFilter(token)
    if (filter) {
      wordFilters.push(filter)
    } else if (!isStopword(token)) {
      candidates.push(token)
    }
  })

  for (let size = Math.min(candidates.length, 4); size >= 1; size -= 1) {
    for (let start = 0; start + size <= candidates.length; start += 1) {
      const gram = candidates.slice(start, start + size).join(' ')
      const place = lookupPlace(index, gram)
      if (place) {
        const freeText = [...candidates.slice(0, start), ...candidates.slice(start + size)]
          // Numbers right after a place ("mirpur 10") stay with it as an area detail.
          .filter((token) => token.length >= 2 || /\d/.test(token))
        return { place, wordFilters, freeText }
      }
    }
  }

  return { place: null, wordFilters, freeText: candidates.filter((token) => token.length >= 2 || /\d/.test(token)) }
}

/** "Did you mean" for a query with no results: the closest known place name, if close enough. */
export function suggestPlace(index, normalizedQuery = '') {
  const key = placeKey(normalizedQuery)
  if (key.length < 4) return ''
  const maxDistance = key.length >= 7 ? 2 : 1
  let best = ''
  let bestDistance = maxDistance + 1

  for (const [nameKey, name] of index.suggestionNames) {
    if (nameKey === key) return ''
    const distance = editDistance(key, nameKey, maxDistance)
    if (distance < bestDistance) {
      best = name
      bestDistance = distance
    }
  }

  return bestDistance <= maxDistance ? best : ''
}

/**
 * Closest known place for one misspelled word, or null. Needs 4+ characters; allows 1 edit
 * (2 for 7+ characters). The nearest name wins, then district before area. `ambiguous` is set
 * when two different places are equally close, so the caller suggests instead of correcting.
 *
 * @returns {null | { name: string, level: 0|1|2, distance: number, ambiguous: boolean }}
 */
export function correctPlaceWord(index, word = '') {
  const key = placeKey(word)
  if (key.length < 4 || /\d/.test(key) || isNeverCorrected(key)) return null
  if (lookupPlace(index, word)) return null

  const maxDistance = key.length >= 7 ? 2 : 1
  let best = null

  for (const [nameKey, entry] of index.corrections) {
    const distance = editDistance(key, nameKey, maxDistance)
    if (distance > maxDistance) continue
    // Nearest first, then district before area, then the name that starts with the same letter
    // (people rarely mistype the first letter: "mherpur" is Meherpur, not Sherpur).
    const rank = distance * 100 + entry.level * 10 + (nameKey[0] === key[0] ? 0 : 1)
    if (!best || rank < best.rank) {
      best = { name: entry.name, level: entry.level, distance, rank, ambiguous: false }
    } else if (rank === best.rank && entry.name !== best.name) {
      best.ambiguous = true
    }
  }

  if (!best) return null
  const { rank: _rank, ...result } = best
  return result
}

/**
 * Spell-corrects the words of a query that did not resolve to anything ("dhka mirpur" ->
 * "Dhaka mirpur"). District and division typos are applied straight away; area-level typos only
 * when `areas` is set (the caller does that after the literal search found nothing).
 *
 * @returns {{ applied: string, suggestion: string }} corrected query text, '' when unchanged
 */
export function correctQuery(index, normalizedQuery = '', { areas = false } = {}) {
  const tokens = normalizedQuery.split(' ').filter(Boolean)
  const unresolved = new Set(resolveQuery(index, normalizedQuery).freeText)
  // A district split by a stray space ("dha kaka", "syl het"): join two neighbouring unknown words.
  const merged = []
  for (let position = 0; position < tokens.length; position += 1) {
    const [first, second] = [tokens[position], tokens[position + 1]]
    const pairFix =
      second && unresolved.has(first) && unresolved.has(second) && !correctPlaceWord(index, first) && !correctPlaceWord(index, second)
        ? correctPlaceWord(index, first + second)
        : null
    if (pairFix && pairFix.level === 0 && !pairFix.ambiguous) {
      merged.push({ token: pairFix.name, fix: pairFix })
      position += 1
    } else {
      merged.push({ token: first, fix: unresolved.has(first) ? correctPlaceWord(index, first) : null })
    }
  }

  const applied = merged.map(({ token }) => token)
  const suggested = [...applied]
  let didApply = merged.length < tokens.length
  let didSuggest = false

  merged.forEach(({ token, fix }, position) => {
    if (!fix || fix.name === token) return
    suggested[position] = fix.name
    didSuggest = true
    if (!fix.ambiguous && (fix.level === 0 || areas)) {
      applied[position] = fix.name
      didApply = true
    }
  })

  return {
    applied: didApply ? applied.join(' ') : '',
    suggestion: didSuggest && !didApply ? suggested.join(' ') : '',
  }
}

/**
 * Completions for the word being typed: places whose name starts with it (districts first), then
 * the spelling fix for it if there is one. Earlier words are kept: "flat dha" -> "flat Dhaka".
 */
export function suggestPlaces(index, text = '', limit = 8) {
  const words = normalizeQuery(text).split(' ').filter(Boolean)
  const last = words.pop() || ''
  const key = placeKey(last)
  if (key.length < 2) return []

  const matches = []
  for (const [nameKey, entry] of index.corrections) {
    if (nameKey.startsWith(key) && placeKey(entry.name) !== key) matches.push(entry)
  }
  matches.sort((a, b) => a.level - b.level || a.name.length - b.name.length || a.name.localeCompare(b.name))

  const names = [...new Set(matches.map((entry) => entry.name))]
  const fix = correctPlaceWord(index, last)
  if (fix && !names.includes(fix.name)) names.push(fix.name)

  const prefix = words.length ? `${words.join(' ')} ` : ''
  return names.slice(0, limit).map((name) => `${prefix}${name}`)
}
