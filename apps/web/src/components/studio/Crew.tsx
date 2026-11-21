"use client";

import { CREW, type CrewStatus } from "@trip/protocol";
import { Check, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { cn } from "@/lib/cn";

export interface CrewMember { id: string; short: string; name: string; state: CrewStatus["state"]; note: string | null }

export function crewRoster(crew: CrewStatus[]): CrewMember[] {
  const byId = new Map(crew.map((c) => [c.id, c]));
  const known = CREW.map((c) => ({ id: c.id as string, short: c.short as string, name: c.name as string, state: byId.get(c.id)?.state ?? ("idle" as const), note: byId.get(c.id)?.note ?? null }));
  const extra = crew.filter((c) => !CREW.some((k) => k.id === c.id)).map((c) => ({ id: c.id, short: c.id.slice(0, 2).replace(/^./, (x) => x.toUpperCase()), name: c.id.replace(/_/g, " "), state: c.state, note: c.note }));
  return [...known, ...extra];
}

const STATE_WORD: Record<CrewStatus["state"], string> = { idle: "Standing by", working: "Working", done: "Done", failed: "Hit a problem" };

export function Avatar({ m, size = 26, still = false }: { m: CrewMember; size?: number; still?: boolean }) {
  return (
    <span
      className={cn(
        "relative grid shrink-0 place-items-center rounded-full font-mono font-medium leading-none transition-colors duration-300",
        m.state === "working" && "bg-accent-soft text-accent-deep shadow-[inset_0_0_0_1.5px_var(--accent)]",
        m.state === "working" && !still && "pulse-ring",
        m.state === "done" && "bg-surface text-ink shadow-[inset_0_0_0_1.5px_var(--line-strong)]",
        m.state === "idle" && "bg-sunken text-ink-3",
        m.state === "failed" && "bg-bad-soft text-bad",
      )}
      style={{ width: size, height: size, fontSize: Math.round(size * 0.37) }}
      data-crew={m.id} data-state={m.state}
    >
      {m.short}
      {m.state === "done" ? <span className="absolute -bottom-0.5 -right-0.5 grid size-[11px] place-items-center rounded-full bg-ok text-paper ring-2 ring-paper" aria-hidden><Check size={7} strokeWidth={4} /></span> : null}
      {m.state === "failed" ? <span className="absolute -bottom-0.5 -right-0.5 grid size-[11px] place-items-center rounded-full bg-bad text-paper ring-2 ring-paper" aria-hidden><X size={7} strokeWidth={4} /></span> : null}
    </span>
  );
}

/** Crew presence: who is working, who is done, and what each last said. Announces progress politely. */
export function CrewStrip({ crew }: { crew: CrewStatus[] }) {
  const roster = useMemo(() => crewRoster(crew), [crew]);
  const [active, setActive] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [tabStop, setTabStop] = useState(0);
  const wrap = useRef<HTMLDivElement>(null);
  const working = roster.filter((m) => m.state === "working");
  const done = roster.filter((m) => m.state === "done").length;
  const current = roster.find((m) => m.id === active) ?? null;

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => { if (wrap.current && !wrap.current.contains(e.target as Node)) setOpen(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("pointerdown", onDown); document.removeEventListener("keydown", onKey); };
  }, [open]);

  const announcement = working.length > 0 ? working.map((m) => `${m.name}: ${m.note ?? "working"}`).join(". ") : done > 0 ? "The crew is waiting for you." : "";

  return (
    <div ref={wrap} className="relative" onMouseLeave={() => setActive(null)}>
      <span className="sr-only" aria-live="polite" data-testid="crew-live">{announcement}</span>

      {/* wide screens: every agent, hover or focus for the latest note */}
      <ul
        className="hidden items-center gap-1 wide:flex" aria-label="Crew (arrow keys move along it)"
        onKeyDown={(e) => {
          // One tab stop for the whole strip: fourteen avatars should not stand between the keyboard and the conversation.
          const keys: Record<string, number> = { ArrowRight: 1, ArrowLeft: -1 };
          const step = keys[e.key];
          if (e.key === "Escape") { setActive(null); return; }
          if (!step && e.key !== "Home" && e.key !== "End") return;
          const items = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>("button"));
          const at = items.indexOf(document.activeElement as HTMLButtonElement);
          const next = e.key === "Home" ? 0 : e.key === "End" ? items.length - 1 : (at + (step ?? 0) + items.length) % items.length;
          e.preventDefault();
          items[next]?.focus();
          setTabStop(next);
        }}
      >
        {roster.map((m, i) => (
          <li key={m.id}>
            <button
              type="button" tabIndex={i === Math.min(tabStop, roster.length - 1) ? 0 : -1} className="grid rounded-full outline-offset-2" aria-label={`${m.name}: ${STATE_WORD[m.state]}${m.note ? `. ${m.note}` : ""}`}
              onMouseEnter={() => setActive(m.id)} onFocus={() => setActive(m.id)} onBlur={() => setActive(null)}
            >
              <Avatar m={m} />
            </button>
          </li>
        ))}
      </ul>
      {current ? (
        <div className="absolute right-0 top-[calc(100%+10px)] z-50 hidden w-[280px] rounded-2xl border border-line bg-surface p-3.5 shadow-pop anim-fade wide:block" role="tooltip" data-testid="crew-popover">
          <div className="flex items-center gap-2.5">
            <Avatar m={current} size={30} />
            <div className="min-w-0 leading-tight">
              <div className="truncate text-[14px] font-semibold">{current.name}</div>
              <div className={cn("text-[12px]", current.state === "working" ? "text-accent-deep" : current.state === "failed" ? "text-bad" : "text-ink-3")}>{STATE_WORD[current.state]}</div>
            </div>
          </div>
          <p className="mt-2.5 text-[13px] leading-snug text-ink-2">{current.note ?? (current.state === "idle" ? "Has not been needed yet." : "No note yet.")}</p>
        </div>
      ) : null}

      {/* narrower screens: a summary pill that opens the full list */}
      <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} aria-label={`Crew: ${working.length} working, ${done} done`} className="flex h-11 items-center gap-1.5 rounded-full border border-line bg-surface pl-2 pr-2.5 desk:h-9 desk:pl-1.5 wide:hidden" data-testid="crew-pill">
        <span className="flex -space-x-1.5">
          {(working.length > 0 ? working : roster.filter((m) => m.state === "done")).slice(0, 2).map((m, i) => <span key={m.id} className={i > 0 ? "hidden desk:block" : undefined}><Avatar m={m} size={24} still /></span>)}
          {working.length === 0 && done === 0 ? <span className="grid size-6 place-items-center rounded-full bg-sunken font-mono text-[9px] text-ink-3">{roster.length}</span> : null}
        </span>
        {working.length > 0 ? <span className="relative ml-0.5 size-1.5 rounded-full bg-accent pulse-ring" aria-hidden /> : null}
        <span className="text-[12px] font-semibold tnum text-ink-2">{working.length > 0 ? <>{working.length}<span className="hidden desk:inline"> working</span></> : `${done}/${roster.length}`}</span>
      </button>
      {open ? (
        <div className="absolute right-0 top-[calc(100%+8px)] z-50 max-h-[62dvh] w-[min(86vw,320px)] overflow-y-auto rounded-2xl border border-line bg-surface p-2 shadow-pop anim-rise wide:hidden" data-testid="crew-list">
          <ul className="divide-y divide-line">
            {roster.map((m) => (
              <li key={m.id} className="flex items-start gap-2.5 px-1.5 py-2">
                <Avatar m={m} size={26} />
                <div className="min-w-0 leading-snug">
                  <div className="text-[13px] font-semibold">{m.name} <span className={cn("font-normal", m.state === "working" ? "text-accent-deep" : "text-ink-3")}>· {STATE_WORD[m.state]}</span></div>
                  {m.note ? <div className="text-[12.5px] text-ink-2">{m.note}</div> : null}
                </div>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
