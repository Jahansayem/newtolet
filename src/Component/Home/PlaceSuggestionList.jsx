'use client'

import React, { useMemo } from 'react'
import { SEARCH_LOCATION_INDEX } from '../../lib/search/sharedIndex.js'
import { suggestPlaces } from '../../lib/search/locationIndex.js'

/**
 * Place-name suggestions for a keyword box, shown by the browser as the visitor types
 * ("mir" -> Mirpur, Mirsharai; "flat dha" -> flat Dhaka, flat Dhamrai). Give the input
 * `list={id}`. Misspellings are handled after submit by the search itself.
 */
const PlaceSuggestionList = ({ id, query = '' }) => {
  const suggestions = useMemo(() => suggestPlaces(SEARCH_LOCATION_INDEX, query), [query])

  return (
    <datalist id={id}>
      {suggestions.map((suggestion) => (
        <option key={suggestion} value={suggestion} />
      ))}
    </datalist>
  )
}

export default PlaceSuggestionList
