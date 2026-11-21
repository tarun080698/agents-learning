import { TTL, cached } from "./cache";
import { ToolError } from "./errors";
import { requestJson } from "./http";
import { TOOL_PRICES, recordToolCall } from "./usage";

export interface ClimateNormal {
  month: number;
  avgHighC: number;
  avgLowC: number;
  /** Average number of days in the month with at least 1 mm of precipitation. */
  rainDays: number;
  precipMm: number;
  /** Years averaged. */
  years: [number, number];
  source: string;
}

export interface ForecastDay { date: string; highC: number | null; lowC: number | null; precipProbability: number | null; precipMm: number | null; weatherCode: number | null; summary: string }
export interface Forecast { days: ForecastDay[]; source: string }

interface Daily { time?: string[]; temperature_2m_max?: (number | null)[]; temperature_2m_min?: (number | null)[]; precipitation_sum?: (number | null)[]; precipitation_probability_max?: (number | null)[]; weather_code?: (number | null)[] }

const r1 = (n: number) => Math.round(n * 10) / 10;
const coord = (n: number) => Math.round(n * 100) / 100;
const iso = (d: Date) => d.toISOString().slice(0, 10);

function checkPoint(tool: string, lat: number, lng: number): void {
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) throw new ToolError(tool, "invalid_input", "lat/lng out of range");
}

/** Monthly climate normals from the last five complete years of the Open-Meteo historical archive (ERA5). No key needed. */
export async function climate(lat: number, lng: number, month: number, opts: { signal?: AbortSignal; now?: Date } = {}): Promise<ClimateNormal> {
  const tool = "weather.climate";
  checkPoint(tool, lat, lng);
  if (!Number.isInteger(month) || month < 1 || month > 12) throw new ToolError(tool, "invalid_input", "month must be 1..12");
  const lastYear = (opts.now ?? new Date()).getUTCFullYear() - 1;
  const firstYear = lastYear - 4;
  const args = { lat: coord(lat), lng: coord(lng), month, firstYear, lastYear };
  return cached(tool, args, TTL.climate, async () => {
    const url = `https://archive-api.open-meteo.com/v1/archive?latitude=${args.lat}&longitude=${args.lng}&start_date=${firstYear}-01-01&end_date=${lastYear}-12-31&daily=temperature_2m_max,temperature_2m_min,precipitation_sum&timezone=auto`;
    const json = await requestJson<{ daily?: Daily }>(tool, url, { signal: opts.signal, timeoutMs: 12_000 });
    recordToolCall(tool, TOOL_PRICES[tool]);
    const daily = json.daily;
    if (!daily?.time?.length) throw new ToolError(tool, "parse", "no daily data in response");
    const prefix = `-${String(month).padStart(2, "0")}-`;
    let highs = 0, lows = 0, nHigh = 0, nLow = 0, rainy = 0, precip = 0;
    const yearsSeen = new Set<string>();
    daily.time.forEach((date, i) => {
      if (!date.includes(prefix)) return;
      const hi = daily.temperature_2m_max?.[i], lo = daily.temperature_2m_min?.[i], rain = daily.precipitation_sum?.[i];
      if (typeof hi === "number") { highs += hi; nHigh += 1; }
      if (typeof lo === "number") { lows += lo; nLow += 1; }
      if (typeof rain === "number") { precip += rain; if (rain >= 1) rainy += 1; yearsSeen.add(date.slice(0, 4)); }
    });
    const years = Math.max(1, yearsSeen.size);
    if (nHigh === 0 || nLow === 0) throw new ToolError(tool, "parse", "no temperatures for that month");
    return { month, avgHighC: r1(highs / nHigh), avgLowC: r1(lows / nLow), rainDays: r1(rainy / years), precipMm: Math.round(precip / years), years: [firstYear, lastYear], source: "https://open-meteo.com/en/docs/historical-weather-api" };
  });
}

const WMO: [number, string][] = [
  [0, "clear"], [1, "mostly clear"], [2, "partly cloudy"], [3, "overcast"], [48, "fog"], [57, "drizzle"], [67, "rain"], [77, "snow"], [82, "rain showers"], [86, "snow showers"], [99, "thunderstorms"],
];
const describe = (code: number | null): string => (code === null ? "unknown" : WMO.find(([max]) => code <= max)?.[1] ?? "unknown");

/** Daily forecast from Open-Meteo. Returns null when the range is not within the next 16 days (use climate() instead). */
export async function forecast(lat: number, lng: number, startISO: string, endISO: string, opts: { signal?: AbortSignal; now?: Date } = {}): Promise<Forecast | null> {
  const tool = "weather.forecast";
  checkPoint(tool, lat, lng);
  const start = startISO?.slice(0, 10), end = endISO?.slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(start ?? "") || !/^\d{4}-\d{2}-\d{2}$/.test(end ?? "") || end < start) throw new ToolError(tool, "invalid_input", "startISO and endISO must be dates with start <= end");
  const now = opts.now ?? new Date();
  const today = iso(now);
  const horizon = iso(new Date(now.getTime() + 15 * 86_400_000));
  if (start < today || end > horizon) return null;
  const args = { lat: coord(lat), lng: coord(lng), start, end };
  try {
    return await cached(tool, args, TTL.forecast, async () => {
      const url = `https://api.open-meteo.com/v1/forecast?latitude=${args.lat}&longitude=${args.lng}&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,precipitation_sum&start_date=${start}&end_date=${end}&timezone=auto`;
      const json = await requestJson<{ daily?: Daily }>(tool, url, { signal: opts.signal });
      recordToolCall(tool, TOOL_PRICES[tool]);
      const daily = json.daily;
      if (!daily?.time?.length) throw new ToolError(tool, "parse", "no daily data in response");
      const days: ForecastDay[] = daily.time.map((date, i) => {
        const code = daily.weather_code?.[i] ?? null;
        return {
          date, highC: daily.temperature_2m_max?.[i] ?? null, lowC: daily.temperature_2m_min?.[i] ?? null,
          precipProbability: daily.precipitation_probability_max?.[i] ?? null, precipMm: daily.precipitation_sum?.[i] ?? null, weatherCode: code, summary: describe(code),
        };
      });
      return { days, source: "https://open-meteo.com/en/docs" } satisfies Forecast;
    });
  } catch (error) {
    // The API answers 400 when the dates fall outside what it can forecast.
    if (error instanceof ToolError && error.code === "http" && error.status === 400) return null;
    throw error;
  }
}
