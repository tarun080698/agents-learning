"use client";

import type { CardPayload } from "@trip/protocol";
import { TriangleAlert } from "lucide-react";
import { REFINE_MISS } from "@/lib/cards";

type Of<T extends CardPayload["type"]> = Extract<CardPayload, { type: T }>;

export function UserMessage({ payload }: { payload: Of<"user_message"> }) {
  return (
    <div className="flex justify-end pl-10">
      <p className="max-w-[85%] whitespace-pre-wrap rounded-[20px] rounded-br-md bg-ink px-4 py-2.5 text-[15px] leading-snug text-paper">{payload.text}</p>
    </div>
  );
}

/** The Concierge is the only voice: set in the display face, no bubble. */
export function ConciergeMessage({ payload }: { payload: Of<"message"> }) {
  // "I could not do all of that: …" is the answer to a change request: it is set apart so it is not read past.
  if (REFINE_MISS.test(payload.text.trim())) {
    return (
      <div className="flex items-start gap-3 rounded-[20px] border border-warn/40 bg-warn-soft px-3.5 py-3" role="status" data-testid="refine-miss-message">
        <span className="mt-0.5 grid size-7 shrink-0 place-items-center rounded-full bg-warn text-paper" aria-hidden><TriangleAlert size={14} /></span>
        <p className="min-w-0 text-[15px] leading-snug text-ink">
          <span className="sr-only">Concierge: </span>
          <b className="font-semibold">I could not do all of that.</b>{" "}{payload.text.trim().replace(REFINE_MISS, "").replace(/^./, (c) => c.toUpperCase())}
        </p>
      </div>
    );
  }
  return (
    <div className="flex items-start gap-3 pr-6">
      <span className="mt-0.5 grid size-7 shrink-0 place-items-center rounded-full bg-accent font-mono text-[10px] font-medium text-accent-ink" aria-hidden>Co</span>
      <p className="font-display text-[21px] leading-[1.28] tracking-[-0.005em] text-ink desk:text-[23px]">
        <span className="sr-only">Concierge: </span>{payload.text}
      </p>
    </div>
  );
}
