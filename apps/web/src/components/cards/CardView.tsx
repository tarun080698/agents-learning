"use client";

import type { Card } from "@trip/protocol";
import { memo, useEffect, useState } from "react";
import { isAnswered, isPassive } from "@/lib/cards";
import { AskCard } from "./AskCard";
import { DayPlanCard } from "./DayPlanCard";
import { DebriefCard } from "./DebriefCard";
import { ChecklistCard, DiningCard } from "./DetailCards";
import { DuelCard } from "./DuelCard";
import { ConciergeMessage, UserMessage } from "./Messages";
import { OptionsCard } from "./OptionsCard";
import { RevealCard } from "./RevealCard";
import { ReviewCard } from "./ReviewCard";
import { DiscoveryCard, GateCard, MemoryPromptCard, NoticeCard } from "./SmallCards";
import { VibeBoardCard } from "./VibeBoardCard";

/** How long an answered card keeps showing the tap that answered it before it folds away. */
const SETTLE_MS = 520;

function useCollapsed(card: Card): boolean {
  const answered = !isPassive(card.payload) && isAnswered(card);
  const [collapsed, setCollapsed] = useState(answered);
  useEffect(() => {
    if (!answered) { setCollapsed(false); return; }
    const t = setTimeout(() => setCollapsed(true), SETTLE_MS);
    return () => clearTimeout(t);
  }, [answered]);
  return collapsed && answered;
}

function CardBody({ card }: { card: Card }) {
  const collapsed = useCollapsed(card);
  const p = card.payload;
  switch (p.type) {
    case "user_message": return <UserMessage payload={p} />;
    case "message": return <ConciergeMessage payload={p} />;
    case "ask": return <AskCard card={card} payload={p} collapsed={collapsed} />;
    case "duel": return <DuelCard card={card} payload={p} collapsed={collapsed} />;
    case "options": return <OptionsCard card={card} payload={p} collapsed={collapsed} />;
    case "notice": return <NoticeCard card={card} payload={p} collapsed={collapsed} />;
    case "discovery": return <DiscoveryCard card={card} payload={p} collapsed={collapsed} />;
    case "day_plan": return <DayPlanCard card={card} payload={p} collapsed={collapsed} />;
    case "dining": return <DiningCard card={card} payload={p} collapsed={collapsed} />;
    case "checklist": return <ChecklistCard card={card} payload={p} collapsed={collapsed} />;
    case "memory_prompt": return <MemoryPromptCard card={card} payload={p} collapsed={collapsed} />;
    case "gate": return <GateCard card={card} payload={p} collapsed={collapsed} />;
    case "review": return <ReviewCard card={card} payload={p} collapsed={collapsed} />;
    case "reveal": return <RevealCard card={card} payload={p} />;
    case "vibe_board": return <VibeBoardCard card={card} payload={p} collapsed={collapsed} />;
    case "debrief": return <DebriefCard card={card} payload={p} collapsed={collapsed} />;
  }
}

export const CardView = memo(function CardView({ card }: { card: Card }) {
  return (
    <div data-card-type={card.payload.type} data-card-id={card.id} data-card-state={isAnswered(card) && !isPassive(card.payload) ? "answered" : "open"} data-slot={card.slotId ?? undefined}>
      <CardBody card={card} />
    </div>
  );
});
