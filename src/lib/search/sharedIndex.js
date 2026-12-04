// One location index for the whole site (search service and the keyword boxes' suggestions).
import locationData from '../../thetolet_locations_bundle.json'
import { createLocationIndex } from './locationIndex.js'

export const SEARCH_LOCATION_INDEX = createLocationIndex(locationData)
