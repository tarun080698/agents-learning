import type { AgentInput, AgentOutput } from "@trip/protocol";
import { z } from "zod";
import { structuredCall, userContent, type RunCtx } from "../claude";
import { SYSTEM } from "./prompt";

const Wire = z.object({ proposals: z.array(z.object({ key: z.string(), label: z.string(), value: z.string(), confidence: z.number() })) });

export async function run(input: AgentInput<"memory_keeper">, ctx: RunCtx): Promise<AgentOutput<"memory_keeper">> {
  ctx.note(input.debrief ? "reading what you said about the trip" : "looking for patterns in your choices");
  const known = new Set(input.existing.map((m) => m.key));
  return structuredCall({
    agent: "memory_keeper", run: ctx, system: SYSTEM, wire: Wire, maxTokens: 3_000,
    content: userContent({
      recentDecisions: input.recentDecisions, existingMemories: input.existing.map((m) => ({ key: m.key, value: m.value })),
      ...(input.debrief ? { afterTheTrip: input.debrief } : {}),
    }),
    toOutput: (w) => ({
      proposals: w.proposals
        .map((p) => ({ key: p.key.trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, ""), label: p.label.trim(), value: (p.value === "true" ? true : p.value === "false" ? false : p.value.trim()) as unknown, confidence: Math.min(0.95, Math.max(0, p.confidence)) }))
        .filter((p) => p.key && p.label && !known.has(p.key) && p.confidence >= 0.5)
        .slice(0, 1),
    }),
  });
}
