"use client";

import type { ProfileCard, VerifiedLevel } from "@trip/protocol";
import { BadgeCheck, CircleDollarSign, FlaskConical, ShieldCheck } from "lucide-react";
import Link from "next/link";
import { useEffect, useId, useRef, useState } from "react";
import { cn } from "@/lib/cn";
import { hashString } from "@/lib/format";
import { TICK, VERIFIED, initials } from "@/lib/social/format";

/* ------------------------------------------------------------------ avatar */

const AVATAR_WASH = ["#0b7b77", "#a56700", "#7a5ab5", "#c53a5d", "#357c3d", "#2f6fc0", "#ad5a22"];

/** A round portrait, or initials on a colour chosen from the handle so the same person always looks the same. */
export function Avatar({ person, size = 36, className }: { person: Pick<ProfileCard, "name" | "handle" | "avatar">; size?: number; className?: string }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [person.avatar]);
  const wash = AVATAR_WASH[hashString(person.handle || person.name) % AVATAR_WASH.length];
  return (
    <span
      className={cn("relative inline-grid shrink-0 select-none place-items-center overflow-hidden rounded-full font-semibold text-white ring-1 ring-line", className)}
      style={{ width: size, height: size, background: wash, fontSize: Math.round(size * 0.38) }}
      aria-hidden
    >
      {initials(person.name)}
      {person.avatar && !failed ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={person.avatar} alt="" loading="lazy" decoding="async" draggable={false} onError={() => setFailed(true)} className="absolute inset-0 size-full object-cover" />
      ) : null}
    </span>
  );
}

/* ------------------------------------------------------------------ the earned tick */

/**
 * The tick nobody can buy. Tapping it (or hovering, or focusing it) says why it was earned, in the profile's own words.
 */
export function Tick({ person, size = 15, className }: { person: Pick<ProfileCard, "tick" | "tickReason" | "name">; size?: number; className?: string }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const box = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", key);
    return () => { document.removeEventListener("pointerdown", away); document.removeEventListener("keydown", key); };
  }, [open]);
  if (!person.tick) return null;
  const t = TICK[person.tick];
  const guide = person.tick === "trusted_guide";
  return (
    <span ref={box} className={cn("relative z-10 inline-flex align-middle", className)} onMouseEnter={() => setOpen(true)} onMouseLeave={() => setOpen(false)}>
      <button
        type="button" aria-label={`${t.label}${person.tickReason ? `: ${person.tickReason}` : ""}`} aria-expanded={open} aria-describedby={open ? id : undefined}
        onClick={(e) => { e.preventDefault(); e.stopPropagation(); setOpen((o) => !o); }}
        className={cn("tap grid min-h-6 min-w-6 place-items-center rounded-full", guide ? "text-accent" : "text-info")}
        // the 24px box reaches past a small icon, but never over the name, the handle or the line below it
        style={size < 24 ? { marginInline: -Math.min(4, (24 - size) / 2) } : undefined}
        data-tick={person.tick}
      >
        {guide ? <ShieldCheck size={size} strokeWidth={2.2} aria-hidden /> : <BadgeCheck size={size} strokeWidth={2.2} aria-hidden />}
      </button>
      {open ? (
        <span id={id} role="tooltip" className="anim-rise absolute left-1/2 top-[calc(100%+8px)] z-40 w-[min(240px,70vw)] -translate-x-1/2 rounded-2xl border border-line bg-surface p-3 text-left text-[12.5px] font-normal leading-snug text-ink-2 shadow-pop">
          <span className={cn("mb-1 flex items-center gap-1.5 text-[12.5px] font-semibold", guide ? "text-accent-deep" : "text-info")}>{t.label}</span>
          {person.tickReason ?? (guide ? "Several verified trips that others copied and booked." : "Took a trip with bookings checked against the plan.")}
          <span className="mt-1.5 block text-[11.5px] text-ink-3">Earned, never bought. Checked every night.</span>
        </span>
      ) : null}
    </span>
  );
}

/** Name, tick and handle on one line, for author strips. The name links to the profile; the tick is its own button. */
export function Byline({ person, className, nameClassName, link = true }: { person: ProfileCard; className?: string; nameClassName?: string; link?: boolean }) {
  const name = <span className={cn("truncate font-semibold text-ink", nameClassName)}>{person.name}</span>;
  return (
    <span className={cn("flex min-w-0 items-center gap-1", className)}>
      {link ? <Link href={`/u/${person.handle}`} className="tap relative z-10 flex min-h-6 min-w-0 items-center underline-offset-2 hover:underline decoration-line-strong">{name}</Link> : name}
      <Tick person={person} />
      <span className="truncate text-ink-3">@{person.handle}</span>
    </span>
  );
}

/* ------------------------------------------------------------------ the verified stamp */

const STAMP: Record<VerifiedLevel, string> = {
  planned: "border-dashed border-ink-3/70 text-ink-3",
  booked: "border-ink text-ink",
  verified: "border-accent text-accent",
};

/**
 * The rubber stamp: Planned (outlined, muted), Booked (ink), Verified (accent, pressed onto the page the first time
 * it is seen). The words say what each level means; the colour only repeats it.
 */
export function Stamp({ level, size = "md", className, animate = true }: { level: VerifiedLevel; size?: "sm" | "md" | "lg"; className?: string; animate?: boolean }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [seen, setSeen] = useState(!animate || level !== "verified");
  useEffect(() => {
    if (seen) return;
    const el = ref.current;
    if (!el || typeof IntersectionObserver === "undefined") { setSeen(true); return; }
    const io = new IntersectionObserver((e) => { if (e.some((x) => x.isIntersecting)) { setSeen(true); io.disconnect(); } }, { threshold: 0.6 });
    io.observe(el);
    return () => io.disconnect();
  }, [seen]);
  const v = VERIFIED[level];
  const dims = size === "sm" ? "px-2 py-[3px] text-[9.5px] gap-1" : size === "lg" ? "px-3.5 py-1.5 text-[13px] gap-1.5" : "px-2.5 py-1 text-[10.5px] gap-1";
  return (
    <span
      ref={ref}
      title={v.note}
      style={{ transform: "rotate(-9deg)" }}
      className={cn(
        "inline-flex rounded-[7px] bg-surface p-[2px] shadow-[0_1px_2px_rgb(0_0_0/0.12)]",
        level === "verified" && seen && animate ? "anim-stamp" : null,
        level === "verified" && !seen ? "opacity-0" : null,
        className,
      )}
      data-verified={level}
    >
      <span className={cn("inline-flex items-center whitespace-nowrap rounded-[5px] border-[1.5px] font-mono font-medium uppercase leading-none tracking-[0.16em]", STAMP[level], dims, level !== "planned" && "stamp-ink")}>
        {level === "verified" ? <BadgeCheck size={size === "lg" ? 14 : 11} strokeWidth={2.4} aria-hidden /> : null}
        {v.label}
      </span>
      <span className="sr-only">: {v.note}</span>
    </span>
  );
}

/* ------------------------------------------------------------------ disclosure labels */

/** FTC: anything that can earn its author money says so, in words, where the post is. */
export function EarnsLabel({ className, onPhoto }: { className?: string; onPhoto?: boolean }) {
  return (
    <span
      className={cn("inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2 py-[3px] text-[11px] font-semibold", onPhoto ? "bg-surface text-ink" : "bg-info-soft text-info", className)}
      title="When someone books a trip copied from this one, its author gets a share of what Trip Studio earns."
      data-testid="earns-label"
    >
      <CircleDollarSign size={12} aria-hidden />Earns from bookings
    </span>
  );
}

/** A post the team made to show how the timeline works, with sample numbers. */
export function DemoLabel({ className }: { className?: string }) {
  return (
    <span className={cn("inline-flex items-center gap-1 whitespace-nowrap rounded-full bg-warn-soft px-2 py-[3px] text-[11px] font-bold uppercase tracking-wider text-warn", className)} title="A sample trip made by the Trip Studio team. Its numbers are examples." data-testid="demo-label">
      <FlaskConical size={11} aria-hidden />Demo
    </span>
  );
}
