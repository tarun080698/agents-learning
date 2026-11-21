import * as engineModule from "@trip/engine";
import * as toolsModule from "@trip/tools";
import type { ForecastLookup, FxLookup, WeatherDay } from "@trip/engine";
import type { Db, EngineApi } from "@engine-contracts";

export type { Db, EngineApi };

interface EngineModule {
  engine?: EngineApi;
  createDb?: () => Db;
  configureEngine?: (o: { fxRate?: FxLookup | null; forecast?: ForecastLookup | null }) => void;
  isMock?: () => boolean;
}
interface ToolsModule {
  fetchPlacePhoto?: (ref: string, w: number) => Promise<{ bytes: Uint8Array; contentType: string }>;
  fx?: { rate: (from: string, to: string) => Promise<{ rate: number }> };
  weather?: { forecast: (lat: number, lng: number, startISO: string, endISO: string) => Promise<{ days: WeatherDay[] } | null> };
}

export class EngineUnavailableError extends Error {
  constructor(what: string) {
    super(`${what} is not available yet`);
    this.name = "EngineUnavailableError";
  }
}

const holder = globalThis as typeof globalThis & { __tripDb?: Db; __tripWired?: unknown };

/**
 * Plugs this process's lookups into the engine, once: exchange rates (so a display-currency change gets its rate
 * from the web process too, the way the worker's does) and, outside demo mode, the forecast the Trip Monitor reads.
 * What is remembered on globalThis is the engine's own function: a dev reload of this file does not repeat the
 * wiring, and a reload of the engine itself (which forgets what it was given) gets it again. True when it wired.
 */
export function wireEngine(mod: EngineModule, tools: ToolsModule, slot: { __tripWired?: unknown } = holder): boolean {
  const configure = mod.configureEngine;
  if (typeof configure !== "function" || slot.__tripWired === configure) return false;
  slot.__tripWired = configure;
  const { fx, weather } = tools;
  if (fx) configure({ fxRate: async (from, to) => (await fx.rate(from, to)).rate });
  if (weather && typeof mod.isMock === "function" && !mod.isMock()) configure({ forecast: async (lat, lng, start, end) => (await weather.forecast(lat, lng, start, end))?.days ?? null });
  return true;
}

/** The engine plus one process-wide database handle (kept on globalThis so dev reloads do not leak pools). */
export function getEngine(): { engine: EngineApi; db: Db } {
  const mod = engineModule as unknown as EngineModule;
  if (!mod.engine || typeof mod.createDb !== "function") throw new EngineUnavailableError("The trip engine");
  wireEngine(mod, toolsModule as unknown as ToolsModule);
  holder.__tripDb ??= mod.createDb();
  return { engine: mod.engine, db: holder.__tripDb };
}

export async function fetchPlacePhoto(ref: string, w: number): Promise<{ bytes: Uint8Array; contentType: string }> {
  const mod = toolsModule as unknown as ToolsModule;
  if (typeof mod.fetchPlacePhoto !== "function") throw new EngineUnavailableError("The photo service");
  return mod.fetchPlacePhoto(ref, w);
}
