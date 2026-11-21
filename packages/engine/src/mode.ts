/** MOCK_AGENTS=true|false forces the mode; `auto` (default) mocks when ANTHROPIC_API_KEY is empty. */
export function isMock(): boolean {
  const mode = (process.env.MOCK_AGENTS ?? "auto").trim().toLowerCase();
  if (mode === "true" || mode === "1") return true;
  if (mode === "false" || mode === "0") return false;
  return !process.env.ANTHROPIC_API_KEY;
}

type LatLng = { lat: number; lng: number };
/** Measured driving minutes from one point to another, or null when no measurement is available. */
export type TransferMeasure = (from: LatLng, to: LatLng) => Promise<number | null>;

let transferMeasure: TransferMeasure | null = null;
/** Units of `to` per 1 unit of `from`, or null when no rate is available. */
export type FxLookup = (from: string, to: string) => Promise<number | null>;
let fxLookup: FxLookup | null = null;
/** One day of forecast, as the Trip Monitor reads it. */
export interface WeatherDay { date: string; highC: number | null; precipProbability: number | null; precipMm: number | null; summary: string }
/** The daily forecast for a place and date range, or null when there is none (too far out, or the lookup failed). */
export type ForecastLookup = (lat: number, lng: number, startISO: string, endISO: string) => Promise<WeatherDay[] | null>;
let forecastLookup: ForecastLookup | null = null;
/**
 * Measured road minutes between every pair of a day's stops (`minutes[i][j]` from point i to point j), or null when
 * nothing could be measured. One call per day of the plan.
 */
export type DayTravelMeasure = (points: LatLng[]) => Promise<(number | null)[][] | null>;
let dayTravel: DayTravelMeasure | null = null;

/**
 * Optional services the host process can plug in. The engine itself does no network I/O; the worker passes a
 * routing lookup here so airport transfers use real driving times in real mode.
 */
export function configureEngine(o: { transferMinutes?: TransferMeasure | null; fxRate?: FxLookup | null; forecast?: ForecastLookup | null; dayTravel?: DayTravelMeasure | null }): void {
  if (o.dayTravel !== undefined) dayTravel = o.dayTravel;
  if (o.transferMinutes !== undefined) transferMeasure = o.transferMinutes;
  if (o.fxRate !== undefined) fxLookup = o.fxRate;
  if (o.forecast !== undefined) forecastLookup = o.forecast;
}
export const getDayTravel = (): DayTravelMeasure | null => dayTravel;
export const getForecastLookup = (): ForecastLookup | null => forecastLookup;
export const getFxLookup = (): FxLookup | null => fxLookup;
export const getTransferMeasure = (): TransferMeasure | null => transferMeasure;
