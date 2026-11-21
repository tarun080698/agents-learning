import { AsyncLocalStorage } from "node:async_hooks";

/** Per-tool call counts and estimated cost, for the cost ledger. */
export interface ToolUsage {
  calls: number; // billable upstream requests
  cacheHits: number;
  usd: number;
  byTool: Record<string, { calls: number; cacheHits: number; usd: number }>;
}

export const createToolUsage = (): ToolUsage => ({ calls: 0, cacheHits: 0, usd: 0, byTool: {} });

/** Process-wide totals since start (or the last reset). */
const totals = createToolUsage();
const scope = new AsyncLocalStorage<ToolUsage>();

function add(target: ToolUsage, tool: string, calls: number, cacheHits: number, usd: number): void {
  target.calls += calls;
  target.cacheHits += cacheHits;
  target.usd += usd;
  const entry = (target.byTool[tool] ??= { calls: 0, cacheHits: 0, usd: 0 });
  entry.calls += calls;
  entry.cacheHits += cacheHits;
  entry.usd += usd;
}

export function recordToolCall(tool: string, usd: number): void {
  add(totals, tool, 1, 0, usd);
  const scoped = scope.getStore();
  if (scoped) add(scoped, tool, 1, 0, usd);
}

export function recordCacheHit(tool: string): void {
  add(totals, tool, 0, 1, 0);
  const scoped = scope.getStore();
  if (scoped) add(scoped, tool, 0, 1, 0);
}

/** Runs `fn` and returns what the tools called inside it cost (safe under concurrency: scoped per async context). */
export async function withToolUsage<T>(fn: () => Promise<T>): Promise<{ result: T; usage: ToolUsage }> {
  const usage = createToolUsage();
  const result = await scope.run(usage, fn);
  return { result, usage };
}

/** Runs `fn` so that its tool calls are counted into an existing counter. */
export function trackToolUsage<T>(usage: ToolUsage, fn: () => Promise<T>): Promise<T> {
  return scope.run(usage, fn);
}

export function getToolUsageTotals(): ToolUsage {
  return JSON.parse(JSON.stringify(totals)) as ToolUsage;
}

export function resetToolUsageTotals(): void {
  totals.calls = 0;
  totals.cacheHits = 0;
  totals.usd = 0;
  totals.byTool = {};
}

/** Estimated list prices per request, USD. Google Maps Platform bills by SKU; these are the tiers our field masks fall into. */
export const TOOL_PRICES = {
  "places.searchText": 0.04, // Text Search Enterprise + Atmosphere (rating, price level, editorial summary)
  "places.details": 0.025, // Place Details Enterprise + Atmosphere
  "places.photo": 0.007, // Place Photos
  "routes.matrixElement": 0.005, // Compute Route Matrix Essentials, per element
  "weather.climate": 0,
  "weather.forecast": 0,
  "fx.rate": 0,
} as const;
