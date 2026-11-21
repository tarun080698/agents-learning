import type { TripSummary } from "@trip/protocol";
import { ArrowRight, BookOpen } from "lucide-react";
import Link from "next/link";
import { cn } from "@/lib/cn";
import { dateRange, relativeTime, shortTitle, titleCase } from "@/lib/format";
import { dualMoney } from "@/lib/money";
import type { TripExtra } from "@/lib/useTrips";
import { Photo } from "../ui/Photo";

const STATUS_TONE: Record<TripSummary["status"], string> = {
  draft: "bg-sunken text-ink-2", planning: "bg-accent-soft text-accent-deep", ready: "bg-ok-soft text-ok", booked: "bg-ok-soft text-ok",
  traveling: "bg-info-soft text-info", completed: "bg-sunken text-ink-2", archived: "bg-sunken text-ink-3",
};

export function TripCard({ trip, extra, compact }: { trip: TripSummary; extra?: TripExtra; compact?: boolean }) {
  const { decided, required } = trip.progress;
  const pct = required > 0 ? Math.min(1, decided / required) : 0;
  const ready = trip.status === "ready" || trip.status === "booked" || trip.status === "traveling" || trip.status === "completed";
  const dates = dateRange(trip.dates.start, trip.dates.end);
  return (
    <article className="group relative flex flex-col overflow-hidden rounded-[22px] border border-line bg-surface shadow-card transition-transform duration-200 ease-out hover:-translate-y-0.5" data-trip={trip.id} data-status={trip.status}>
      <div className={cn("relative", compact ? "h-[92px]" : "h-[128px]")}>
        <Photo src={extra?.photo ?? null} alt="" seed={trip.title} kind="trip" bare className="absolute inset-0" />
        <div className="absolute inset-0 bg-gradient-to-t from-black/70 via-black/20 to-black/10" aria-hidden />
        <span className={cn("absolute left-3 top-3 rounded-full px-2.5 py-1 text-[11px] font-bold uppercase tracking-wider", STATUS_TONE[trip.status])}>{ready && trip.version > 0 ? `${titleCase(trip.status)} · v${trip.version}` : titleCase(trip.status)}</span>
        {extra?.mock ? <span className="absolute right-3 top-3 rounded-full bg-warn-soft px-2 py-1 text-[10px] font-bold uppercase tracking-wider text-warn" title="The agents were simulated for this trip: places, prices and times are samples." data-testid="trip-demo">Demo data</span> : null}
        <h3 className="absolute inset-x-0 bottom-0 truncate px-4 pb-2.5 font-display text-[27px] leading-tight text-white" title={trip.title}>{shortTitle(trip.title, dates)}</h3>
      </div>
      <div className="flex flex-1 flex-col gap-3 p-4">
        <div className="flex items-center justify-between gap-2 text-[12.5px] text-ink-3">
          <span className="truncate">{dates || "Dates open"}</span>
          {extra?.total != null && extra.total > 0 ? (
            <span className="shrink-0 font-semibold text-ink tnum" data-testid="trip-total" title={`${extra.final ? "Total of the locked plan" : "Total of what is decided so far"}${dualMoney(extra.total, extra.currency ?? "USD", extra.display).secondary ? ` · ${dualMoney(extra.total, extra.currency ?? "USD", extra.display).secondary}` : ""}`}>
              {dualMoney(extra.total, extra.currency ?? "USD", extra.display).primary}{extra.final ? "" : <span className="font-normal text-ink-3"> so far</span>}
            </span>
          ) : null}
        </div>
        <div>
          <div className="mb-1.5 flex items-center justify-between text-[12px]">
            <span className="truncate font-medium text-ink-2">{ready ? "Everything decided" : (trip.nextAction ?? "Pick up where you left off")}</span>
            <span className="shrink-0 pl-2 font-mono tnum text-ink-3">{decided}/{required}</span>
          </div>
          <div className="h-1.5 overflow-hidden rounded-full bg-sunken" role="progressbar" aria-valuemin={0} aria-valuemax={required} aria-valuenow={decided} aria-label="Decisions made">
            <div className={cn("h-full origin-left rounded-full", ready ? "bg-ok" : "bg-accent")} style={{ transform: `scaleX(${pct})` }} />
          </div>
        </div>
        <div className="mt-auto flex items-center gap-2">
          <Link href={`/trips/${trip.id}`} className="inline-flex h-11 items-center gap-1.5 rounded-full bg-ink px-4 text-[13px] font-semibold text-paper transition-transform duration-100 after:absolute after:inset-0 active:scale-[0.96] desk:h-9" data-testid="resume">
            {ready ? "Open" : "Resume"} <ArrowRight size={13} aria-hidden />
          </Link>
          <span className="order-last ml-auto shrink-0 pl-1 text-[12px] text-ink-3" suppressHydrationWarning>{relativeTime(trip.updatedAt)}</span>
          {ready ? <Link href={`/trips/${trip.id}/dossier`} className="relative z-10 inline-flex h-11 items-center gap-1.5 rounded-full border border-line-strong px-3.5 text-[13px] font-semibold hover:bg-sunken desk:h-9"><BookOpen size={13} aria-hidden />Dossier</Link> : null}
        </div>
      </div>
    </article>
  );
}
