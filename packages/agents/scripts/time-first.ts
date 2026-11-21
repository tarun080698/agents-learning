/**
 * How long the FIRST intake of a process takes, with and without warming up: the number behind "first reply".
 *   pnpm --filter @trip/agents exec tsx --env-file=../../.env.local scripts/time-first.ts [none|head|model]
 */
import { keepAlive, prewarm, runAgent } from "../src/index";

const mode = process.argv[2] ?? "none";
const prompt = "JFK to Chicago for a weekend in March";
const once = async (label: string): Promise<void> => {
  const t0 = Date.now();
  const r = await runAgent("intake", { prompt, today: new Date().toISOString().slice(0, 10), memories: [] }, { mock: false });
  console.log(label, Date.now() - t0, "ms", "out", r.usage.outputTokens, "in", r.usage.inputTokens);
};

if (mode === "head") {
  const t = Date.now();
  await prewarm();
  console.log("prewarm (import + HEAD)", Date.now() - t, "ms");
  await new Promise((r) => setTimeout(r, 2_000));
}
if (mode === "model") {
  const t = Date.now();
  await prewarm();
  const { warmModel } = await import("../src/claude");
  await warmModel("claude-haiku-5-5");
  console.log("prewarm (import + one-token call)", Date.now() - t, "ms");
  await new Promise((r) => setTimeout(r, 2_000));
}
await once("first ");
await once("second");
await new Promise((r) => setTimeout(r, 8_000));
await once("after 8 s idle");
if (mode !== "none") {
  await keepAlive();
}
