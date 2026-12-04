// Regenerates the seed rows of supabase/migrations/20261204090000_search_canonical_location.sql
// (between the <seed> markers) from the location bundle and the search aliases, so the database
// and the website resolve place names from one source.
//
//   node scripts/build-search-locations-sql.mjs
import { readFileSync, writeFileSync } from 'node:fs'
import { DISTRICT_STORED_SPELLINGS, placeAliasEntries } from '../src/lib/search/aliases.js'
import { placeKey } from '../src/lib/search/normalize.js'

const root = new URL('..', import.meta.url)
const bundle = JSON.parse(readFileSync(new URL('src/thetolet_locations_bundle.json', root), 'utf8'))
const migrationUrl = new URL('supabase/migrations/20261204090000_search_canonical_location.sql', root)

const rows = new Map()
const add = (key, kind, district, division) => {
  if (key) rows.set(`${key}|${kind}|${district}`, { key, kind, district, division })
}

const divisions = new Map()
const districts = new Map()
const upazilas = new Map()

for (const division of bundle.divisions) {
  divisions.set(placeKey(division.name), division.name)
  for (const district of division.districts) {
    districts.set(placeKey(district.name), { district: district.name, division: division.name })
    for (const upazila of district.upazillas || []) {
      if (/^others?$/i.test(upazila.name)) continue
      const key = placeKey(upazila.name)
      upazilas.set(key, [...(upazilas.get(key) || []), { district: district.name, division: division.name }])
    }
  }
}

const addPlace = (key, targetKey) => {
  if (divisions.has(targetKey)) add(key, 'division', '', divisions.get(targetKey))
  const district = districts.get(targetKey)
  if (district) add(key, 'district', district.district, district.division)
  for (const entry of upazilas.get(targetKey) || []) add(key, 'upazila', entry.district, entry.division)
}

for (const key of new Set([...divisions.keys(), ...districts.keys(), ...upazilas.keys()])) addPlace(key, key)
for (const [aliasKey, english] of placeAliasEntries()) addPlace(aliasKey, placeKey(english))
for (const [district, spellings] of Object.entries(DISTRICT_STORED_SPELLINGS)) {
  for (const spelling of spellings) addPlace(placeKey(spelling), placeKey(district))
}

const literal = (value) => `'${String(value).replace(/'/g, "''")}'`
const sorted = [...rows.values()].sort(
  (a, b) => a.kind.localeCompare(b.kind) || a.division.localeCompare(b.division) || a.district.localeCompare(b.district) || a.key.localeCompare(b.key)
)
const seed = [
  'insert into public.search_locations (key, kind, district, division) values',
  sorted.map((row) => `  (${literal(row.key)}, ${literal(row.kind)}, ${literal(row.district)}, ${literal(row.division)})`).join(',\n') + ';',
].join('\n')

const sql = readFileSync(migrationUrl, 'utf8')
const next = sql.replace(/-- <seed>[\s\S]*?-- <\/seed>/, `-- <seed>\n${seed}\n-- </seed>`)
if (next === sql && !sql.includes(seed)) throw new Error('seed markers not found in migration')
writeFileSync(migrationUrl, next)
console.log(`search_locations seed: ${sorted.length} rows (${[...divisions].length} divisions, ${[...districts].length} districts)`)
