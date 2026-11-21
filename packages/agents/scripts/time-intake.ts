import { AGENT_META, runAgent } from "../src/index";

const prompts = ["Plan a trip for me to Vietnam, 4 nights and 5 days.", "A week in Portugal in May with my wife, from Boston, mid budget, we love food", "Long weekend in Hoi An from Singapore, Feb 26 to Mar 1, vegetarian"];
for (const mode of ["off"] as const) {
  AGENT_META.intake.thinking = mode;
  for (const prompt of prompts) {
    const t0 = Date.now();
    const r = await runAgent("intake", { prompt, today: new Date().toISOString().slice(0, 10), memories: [] }, { mock: false });
    const o = r.output as { blockers: string[]; briefPatch: Record<string, unknown>; ack: string };
    console.log(mode, Date.now() - t0, "ms", "out", r.usage.outputTokens, "|", JSON.stringify(o.blockers), JSON.stringify({ d: o.briefPatch.destination, dates: o.briefPatch.dates, n: o.briefPatch.nights, t: o.briefPatch.travelers, o: o.briefPatch.origin, h: o.briefPatch.hard }), "|", o.ack);
  }
}
