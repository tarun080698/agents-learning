/** The airport table and place helpers live in @trip/knowledge so the agents can use the same data. */
export {
  AIRPORTS, FLIGHT_RULES, METRO_AIRPORTS, ROUTE_CHECK_PREFIX, airportOf, airportTransferMinutes, cleanPlaceName, detourLimitFor, detourRatio, distanceKm, durationBand, flightFacts,
  maxStopsFor, metroAirports, nearestAirport, nonstopHours, reconcileOrigin, resolveOrigin, sameMetro, type Airport,
} from "@trip/knowledge";
