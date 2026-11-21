import * as fxApi from "./fx";
import * as geoApi from "./geo";
import * as placesApi from "./places";
import * as routesApi from "./routes";
import * as validatorsApi from "./validators";
import * as weatherApi from "./weather";

export const places = { searchText: placesApi.searchText, details: placesApi.details, photoUrl: placesApi.photoUrl, fetchPlacePhoto: placesApi.fetchPlacePhoto };
export const routes = { matrix: routesApi.matrix, matrixDetailed: routesApi.matrixDetailed };
export const geo = { haversineKm: geoApi.haversineKm, estimateMinutes: geoApi.estimateMinutes };
export const weather = { climate: weatherApi.climate, forecast: weatherApi.forecast };
export const fx = { rate: fxApi.rate, convert: fxApi.convert };
export const validators = { checkSources: validatorsApi.checkSources, isOfficialSource: validatorsApi.isOfficialSource, dedupeByName: validatorsApi.dedupeByName, nameKey: validatorsApi.nameKey };

export { photoUrl, fetchPlacePhoto, isOpenAt, summarizeOpening, PHOTO_REF, type OpeningSummary, type PlaceLite, type SearchTextArgs } from "./places";
export { haversineKm, estimateMinutes, type TravelMode } from "./geo";
export { type MatrixResult } from "./routes";
export { type ClimateNormal, type Forecast, type ForecastDay } from "./weather";
export { type FxRate } from "./fx";
export { checkSources, isOfficialSource, dedupeByName, type SourceCheck } from "./validators";
export { ToolError, type ToolErrorCode } from "./errors";
export { TTL, cacheKey, stableStringify, closeToolCache, setToolCacheStore, type ToolCacheStore } from "./cache";
export { TOOL_PRICES, createToolUsage, getToolUsageTotals, resetToolUsageTotals, trackToolUsage, withToolUsage, type ToolUsage } from "./usage";
export { TOOL_TIMEOUT_MS } from "./http";
