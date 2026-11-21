import type Anthropic from "@anthropic-ai/sdk";
import type { AgentInput, AgentOutput } from "@trip/protocol";
import { z } from "zod";
import { structuredCall, userContent, type RunCtx } from "../claude";
import { SYSTEM } from "./prompt";

type Block = Anthropic.Beta.BetaContentBlockParam;

const Wire = z.object({
  kind: z.enum(["flight", "stay", "activity", "other"]),
  provider: z.string(), confirmationCode: z.string(), travelerNames: z.array(z.string()),
  startDate: z.string().describe("YYYY-MM-DD, or empty"), endDate: z.string().describe("YYYY-MM-DD, or empty"),
  startTime: z.string().describe("HH:MM (24 h), or empty"), endTime: z.string().describe("HH:MM (24 h), or empty"),
  flightNumbers: z.array(z.string()), fromAirport: z.string(), toAirport: z.string(), propertyName: z.string(), address: z.string(),
  pricePaid: z.number().describe("0 when not stated"), currency: z.string().describe("ISO 4217, or empty"), cancellation: z.string(),
  slotId: z.string().describe("slotId of the candidate this belongs to, or empty"), itemId: z.string().describe("itemId of that candidate, or empty"),
  confidence: z.number(),
});

const IMAGE_TYPES = ["image/jpeg", "image/png", "image/gif", "image/webp"] as const;
type ImageType = (typeof IMAGE_TYPES)[number];

const orNull = (v: string): string | null => v.trim() || null;
const isoDate = (v: string): string | null => (/^\d{4}-\d{2}-\d{2}$/.test(v.trim()) ? v.trim() : null);
const hhmm = (v: string): string | null => (/^\d{1,2}:\d{2}$/.test(v.trim()) ? v.trim().padStart(5, "0") : null);

export async function run(input: AgentInput<"booking_assistant">, ctx: RunCtx): Promise<AgentOutput<"booking_assistant">> {
  ctx.note("reading the confirmation");
  const content: Block[] = [];
  const file = input.file;
  // PDFs and screenshots go to the model as they are; the bytes arrive only for the duration of this call.
  if (file?.dataBase64 && file.mime === "application/pdf") content.push({ type: "document", source: { type: "base64", media_type: "application/pdf", data: file.dataBase64 } });
  else if (file?.dataBase64 && (IMAGE_TYPES as readonly string[]).includes(file.mime)) content.push({ type: "image", source: { type: "base64", media_type: file.mime as ImageType, data: file.dataBase64 } });
  content.push(...userContent({
    today: input.today, hintSlotId: input.hintSlotId, candidates: input.candidates, fileName: file?.name ?? null,
    confirmationText: input.text ? input.text.slice(0, 16_000) : null,
  }));
  const known = new Set(input.candidates.map((c) => `${c.slotId}|${c.itemId ?? ""}`));
  return structuredCall({
    agent: "booking_assistant", run: ctx, system: SYSTEM, wire: Wire, maxTokens: 2_000, content,
    toOutput: (w) => {
      const placed = known.has(`${w.slotId.trim()}|${w.itemId.trim()}`);
      return {
        booking: {
          kind: w.kind, provider: orNull(w.provider), confirmationCode: orNull(w.confirmationCode), travelerNames: w.travelerNames.map((n) => n.trim()).filter(Boolean).slice(0, 12),
          startDate: isoDate(w.startDate), endDate: isoDate(w.endDate), startTime: hhmm(w.startTime), endTime: hhmm(w.endTime),
          flightNumbers: w.flightNumbers.map((n) => n.trim().toUpperCase()).filter(Boolean).slice(0, 8),
          fromAirport: /^[A-Za-z]{3}$/.test(w.fromAirport.trim()) ? w.fromAirport.trim().toUpperCase() : null,
          toAirport: /^[A-Za-z]{3}$/.test(w.toAirport.trim()) ? w.toAirport.trim().toUpperCase() : null,
          propertyName: orNull(w.propertyName), address: orNull(w.address), pricePaid: w.pricePaid > 0 ? w.pricePaid : null,
          currency: /^[A-Za-z]{3}$/.test(w.currency.trim()) ? w.currency.trim().toUpperCase() : null, cancellation: orNull(w.cancellation),
        },
        slotId: placed ? w.slotId.trim() : null, itemId: placed ? orNull(w.itemId) : null,
        confidence: placed ? Math.min(1, Math.max(0, w.confidence)) : Math.min(0.3, Math.max(0, w.confidence)), note: null,
      };
    },
  });
}
