"use client";

import type { Card, CardPayload } from "@trip/protocol";
import { Check } from "lucide-react";
import { useState } from "react";
import { cn } from "@/lib/cn";
import { plural } from "@/lib/format";
import { Button } from "../ui/Button";
import { Photo } from "../ui/Photo";
import { useStudio } from "../studio/context";
import { Collapsed } from "./Shell";

type Vibe = Extract<CardPayload, { type: "vibe_board" }>;

/** One grid of photo tiles in place of the duels: tap everything that feels like this trip, then send. */
export function VibeBoardCard({ card, payload, collapsed }: { card: Card; payload: Vibe; collapsed: boolean }) {
  const { act } = useStudio();
  const [local, setLocal] = useState<string[]>([]);
  const answered = payload.picked != null;
  const picks = payload.picked ?? local;
  const toggle = (id: string) => { if (!answered) setLocal((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id])); };
  const send = (ids: string[]) => { if (!answered) void act({ type: "vibe_pick", cardId: card.id, picks: ids }); };

  if (collapsed) {
    const labels = payload.tiles.filter((t) => picks.includes(t.id)).map((t) => t.label);
    const first = payload.tiles.find((t) => picks.includes(t.id));
    return (
      <div data-testid="vibe-board">
        <Collapsed
          label="Your vibe" tone={labels.length > 0 ? "ok" : "muted"}
          thumb={first ? <Photo src={first.image} alt="" seed={first.label} className="size-8 shrink-0 rounded-full" iconSize={13} /> : undefined}
          value={labels.length > 0 ? labels.join(", ") : "Skipped"}
        />
      </div>
    );
  }

  return (
    <section className="rounded-[22px] border border-line bg-surface p-3 shadow-card desk:p-4" aria-label="Vibe board: tap what feels like this trip" data-testid="vibe-board">
      <div className="mb-2.5 flex items-center justify-between gap-3 px-1">
        <span className="eyebrow">Vibe board</span>
        <span className="text-[12px] text-ink-3">Tap everything that feels like this trip</span>
      </div>
      <div role="group" aria-label="Photos to choose from" className="grid grid-cols-2 gap-2.5 desk:grid-cols-4 desk:gap-3">
        {payload.tiles.map((t) => {
          const on = picks.includes(t.id);
          return (
            <button
              key={t.id} type="button" onClick={() => toggle(t.id)} disabled={answered} aria-pressed={on} data-testid="vibe-tile" data-id={t.id}
              className={cn(
                "group relative block aspect-[4/3] w-full overflow-hidden rounded-[16px] text-left outline-offset-4 transition-[transform,opacity] duration-150 ease-out active:scale-[0.97]",
                on && "ring-[3px] ring-accent ring-offset-2 ring-offset-surface", answered && !on && "opacity-40",
              )}
            >
              <Photo src={t.image} alt="" seed={t.label} scrim className="absolute inset-0 transition-transform duration-500 ease-out group-hover:scale-[1.04]" iconSize={30} />
              {on ? <span className="absolute right-2 top-2 grid size-7 place-items-center rounded-full bg-accent text-accent-ink anim-pin" aria-hidden><Check size={15} strokeWidth={3} /></span> : null}
              <span className="absolute inset-x-0 bottom-0 p-2.5 font-display text-[18px] leading-[1.08] text-white drop-shadow-sm desk:text-[19px]">{t.label}</span>
            </button>
          );
        })}
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-2 px-1">
        <Button variant="primary" disabled={answered || picks.length === 0} onClick={() => send(picks)} data-testid="vibe-send">That&apos;s my vibe</Button>
        <Button variant="quiet" disabled={answered} onClick={() => send([])} data-testid="vibe-skip">Skip</Button>
        <span className="ml-auto text-[12.5px] tnum text-ink-3" role="status">{picks.length > 0 ? `${plural(picks.length, "photo")} picked` : "None picked yet"}</span>
      </div>
    </section>
  );
}
