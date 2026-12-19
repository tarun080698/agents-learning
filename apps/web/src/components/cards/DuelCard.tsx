"use client";

import type { Card, CardPayload } from "@trip/protocol";
import { Check } from "lucide-react";
import { useRef } from "react";
import { cn } from "@/lib/cn";
import { useCardKeys } from "@/lib/useCardKeys";
import { Photo } from "../ui/Photo";
import { VoteTally } from "../social/group/GroupContext";
import { useStudio } from "../studio/context";
import { Collapsed } from "./Shell";

type Duel = Extract<CardPayload, { type: "duel" }>;

export function DuelCard({ card, payload, collapsed }: { card: Card; payload: Duel; collapsed: boolean }) {
  const { act, activeCardId, lastAnsweredId } = useStudio();
  const touch = useRef<{ x: number; y: number } | null>(null);
  const picked = payload.picked;
  const pick = (choice: "a" | "b" | "skip") => { if (picked == null) void act({ type: "duel_pick", cardId: card.id, choice }); };
  useCardKeys(activeCardId === card.id && picked == null, { a: () => pick("a"), b: () => pick("b"), ArrowLeft: () => pick("a"), ArrowRight: () => pick("b") });

  if (collapsed) {
    const side = picked === "a" ? payload.a : picked === "b" ? payload.b : null;
    const other = picked === "a" ? payload.b : payload.a;
    return (
      <Collapsed
        label="This or that" tone={side ? "ok" : "muted"}
        thumb={side ? <Photo src={side.image} alt="" seed={side.label} className="size-8 shrink-0 rounded-full" iconSize={13} /> : undefined}
        value={side ? side.label : "Skipped"} note={side ? `over ${other.label.toLowerCase()}` : undefined}
        action={lastAnsweredId === card.id ? { label: "Undo", onClick: () => void act({ type: "undo" }) } : null}
      />
    );
  }

  const tile = (key: "a" | "b") => {
    const side = payload[key];
    const isPicked = picked === key;
    const isOther = picked != null && picked !== "skip" && !isPicked;
    return (
      <button
        type="button" onClick={() => pick(key)} disabled={picked != null} data-duel={key}
        aria-label={`${side.label} (press ${key.toUpperCase()})`}
        className={cn(
          "group relative block aspect-[4/5] w-full overflow-hidden rounded-[18px] text-left outline-offset-4 desk:aspect-[5/4]",
          "transition-[transform,opacity] duration-150 ease-out active:scale-[0.97]",
          isPicked && "ring-[3px] ring-accent ring-offset-2 ring-offset-surface", isOther && "scale-[0.97] opacity-40",
        )}
      >
        <Photo src={side.image} alt="" seed={side.label} scrim eager className="absolute inset-0 transition-transform duration-500 ease-out group-hover:scale-[1.04]" iconSize={44} />
        <kbd className="absolute left-3 top-3 hidden border-white/40 bg-black/35 text-white backdrop-blur desk:block">{key.toUpperCase()}</kbd>
        {isPicked ? <span className="absolute right-3 top-3 grid size-8 place-items-center rounded-full bg-accent text-accent-ink anim-pin"><Check size={17} strokeWidth={3} /></span> : null}
        <VoteTally target={`duel:${card.id}`} choice={key} onPhoto className={cn("absolute top-3", isPicked ? "right-13" : "right-3")} />
        <span className="absolute inset-x-0 bottom-0 p-3.5 font-display text-[23px] leading-[1.05] text-white drop-shadow-sm desk:p-4 desk:text-[30px]">{side.label}</span>
      </button>
    );
  };

  return (
    <section
      className="rounded-[22px] border border-line bg-surface p-3 shadow-card desk:p-4" aria-label={`This or that: ${payload.a.label} or ${payload.b.label}`}
      onTouchStart={(e) => { const t = e.touches[0]; if (t) touch.current = { x: t.clientX, y: t.clientY }; }}
      onTouchEnd={(e) => {
        const s = touch.current; const t = e.changedTouches[0]; touch.current = null;
        if (!s || !t) return;
        const dx = t.clientX - s.x; const dy = t.clientY - s.y;
        if (Math.abs(dx) > 56 && Math.abs(dx) > Math.abs(dy) * 1.5) pick(dx < 0 ? "a" : "b");
      }}
    >
      <div className="mb-2.5 flex items-center justify-between px-1">
        <span className="eyebrow">This or that</span>
        <span className="text-[12px] text-ink-3 desk:hidden">Tap, or swipe toward your pick</span>
      </div>
      <div className="relative grid grid-cols-2 gap-2.5 desk:gap-3">
        {tile("a")}
        {tile("b")}
        <span className="pointer-events-none absolute left-1/2 top-1/2 grid size-9 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full bg-surface font-display text-[15px] italic text-ink-2 shadow-card" aria-hidden>or</span>
      </div>
      <div className="mt-2.5 flex justify-center">
        <button type="button" onClick={() => pick("skip")} disabled={picked != null} className="tap rounded-full px-3 py-1 text-[12.5px] text-ink-2 underline decoration-line-strong underline-offset-[3px] hover:text-ink disabled:opacity-40">No preference, skip</button>
      </div>
    </section>
  );
}
