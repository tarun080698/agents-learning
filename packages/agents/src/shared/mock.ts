import type { AgentId, AgentRunContext } from "@trip/protocol";
import { AgentAbortedError } from "../errors";
import { AGENT_META } from "../meta";

/** Timestamp used for `retrievedAt` / `checkedAt` in mock output. Set MOCK_NOW to pin it in tests. */
export function mockNow(): string {
  return process.env.MOCK_NOW ?? new Date().toISOString();
}

export function mockDelayMs(): number {
  const raw = Number(process.env.MOCK_DELAY_MS);
  return Number.isFinite(raw) && raw >= 0 ? raw : 700;
}

/** Small deterministic hash -> 0..1 (stable per agent + input, so reruns pace identically). */
export function hash01(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) % 10_000) / 10_000;
}

function sleep(ms: number, signal: AbortSignal | undefined, agent: string): Promise<void> {
  if (signal?.aborted) return Promise.reject(new AgentAbortedError(agent));
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(new AgentAbortedError(agent));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/** Simulated latency: MOCK_DELAY_MS x per-agent factor (+ up to 20% jitter), with the progress notes spread across it. */
export async function mockPause(agent: AgentId, seed: string, notes: string[], ctx: AgentRunContext): Promise<void> {
  const total = mockDelayMs() * AGENT_META[agent].mockDelayFactor * (1 + 0.2 * hash01(`${agent}:${seed}`));
  const steps = Math.max(notes.length, 1);
  for (let i = 0; i < steps; i++) {
    const note = notes[i];
    if (note) {
      try {
        await ctx.onProgress?.(note);
      } catch {
        // progress is best effort
      }
    }
    await sleep(total / steps, ctx.signal, agent);
  }
}
