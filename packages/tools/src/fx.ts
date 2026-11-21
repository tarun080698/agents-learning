import { TTL, cached } from "./cache";
import { ToolError } from "./errors";
import { requestJson } from "./http";
import { TOOL_PRICES, recordToolCall } from "./usage";

export interface FxRate { from: string; to: string; rate: number; date: string; source: string }

const CODE = /^[A-Z]{3}$/;

/**
 * Exchange rate: 1 `from` = `rate` `to`. Uses the Frankfurter API (ECB reference rates, no key). Currencies the ECB does
 * not publish (for example VND) fall back to the open ExchangeRate-API endpoint, also keyless.
 */
export async function rate(from: string, to: string, opts: { signal?: AbortSignal } = {}): Promise<FxRate> {
  const tool = "fx.rate";
  const f = from?.trim().toUpperCase(), t = to?.trim().toUpperCase();
  if (!CODE.test(f ?? "") || !CODE.test(t ?? "")) throw new ToolError(tool, "invalid_input", "currencies must be 3-letter ISO codes");
  if (f === t) return { from: f, to: t, rate: 1, date: new Date().toISOString().slice(0, 10), source: "identity" };
  return cached(tool, { from: f, to: t }, TTL.fx, async () => {
    try {
      const json = await requestJson<{ date?: string; rates?: Record<string, number> }>(tool, `https://api.frankfurter.dev/v1/latest?base=${f}&symbols=${t}`, { signal: opts.signal });
      recordToolCall(tool, TOOL_PRICES[tool]);
      const value = json.rates?.[t];
      if (typeof value === "number" && value > 0) return { from: f, to: t, rate: value, date: json.date ?? "", source: "https://frankfurter.dev/" } satisfies FxRate;
      throw new ToolError(tool, "unsupported", `no ${f}/${t} rate published`);
    } catch (error) {
      const unsupported = error instanceof ToolError && (error.code === "unsupported" || (error.code === "http" && error.status !== null && error.status >= 400 && error.status < 500 && error.status !== 429));
      if (!unsupported) throw error;
    }
    const alt = await requestJson<{ result?: string; rates?: Record<string, number>; time_last_update_utc?: string }>(tool, `https://open.er-api.com/v6/latest/${f}`, { signal: opts.signal });
    recordToolCall(tool, TOOL_PRICES[tool]);
    const value = alt.rates?.[t];
    if (alt.result !== "success" || typeof value !== "number" || value <= 0) throw new ToolError(tool, "unsupported", `no ${f}/${t} rate available`);
    const date = alt.time_last_update_utc ? new Date(alt.time_last_update_utc) : null;
    return { from: f, to: t, rate: value, date: date && !Number.isNaN(date.getTime()) ? date.toISOString().slice(0, 10) : "", source: "https://www.exchangerate-api.com/docs/free" } satisfies FxRate;
  });
}

/** Converts an amount using rate(). */
export async function convert(amount: number, from: string, to: string, opts: { signal?: AbortSignal } = {}): Promise<{ amount: number; rate: FxRate }> {
  const r = await rate(from, to, opts);
  return { amount: amount * r.rate, rate: r };
}
