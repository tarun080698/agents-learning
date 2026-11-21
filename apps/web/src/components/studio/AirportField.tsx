"use client";

import { Plane } from "lucide-react";
import { useMemo } from "react";
import { airportSuggestions, searchAirports, type AirportHint } from "@/lib/airports";
import { cn } from "@/lib/cn";

/**
 * Airport suggestions as one-tap chips: what matches the typed text, or (with nothing typed) the airports of the
 * current city and a few big hubs. Typing any other three-letter code still works; these only make it quicker.
 */
export function AirportSuggestions({ query, current, selected, onPick, className }: {
  query: string; current: { airport?: string | null; city?: string | null } | null; selected?: string | null;
  onPick: (a: AirportHint) => void; className?: string;
}) {
  const list = useMemo(() => {
    const typed = searchAirports(query, 5);
    return typed.length > 0 ? typed : airportSuggestions(current, 5);
  }, [query, current]);
  if (list.length === 0) return null;
  return (
    <ul className={cn("flex flex-wrap gap-1.5", className)} aria-label="Suggested airports" data-testid="airport-suggestions">
      {list.map((a) => {
        const on = selected != null && selected.toUpperCase() === a.code;
        return (
          <li key={a.code}>
            <button
              type="button" onClick={() => onPick(a)} aria-pressed={on} data-airport={a.code} title={`${a.name}, ${a.city}`}
              className={cn(
                "tap inline-flex h-8 items-center gap-1.5 rounded-full border px-2.5 text-[12.5px] transition-[transform,border-color,background-color] duration-100 active:scale-95",
                on ? "border-ink bg-ink text-paper" : "border-line-strong bg-surface text-ink hover:border-ink",
              )}
            >
              <Plane size={11} className="opacity-60" aria-hidden />
              <b className="font-mono font-medium tracking-wide">{a.code}</b>
              <span className={cn("max-w-[110px] truncate", on ? "opacity-80" : "text-ink-3")}>{a.city}</span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}
