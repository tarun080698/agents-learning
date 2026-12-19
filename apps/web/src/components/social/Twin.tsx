"use client";

import type { PostDetail } from "@trip/protocol";
import { Check, Scale } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { airportByCode } from "@/lib/airports";
import { plural } from "@/lib/format";
import { formatMoney } from "@/lib/money";
import { startTwin } from "@/lib/social/api";
import { perPerson, travelersText } from "@/lib/social/format";
import { Button } from "../ui/Button";
import { Panel } from "./Panel";
import { loginHref } from "./PostCard";

/** The per-person budget the twin is planned to: about a third, rounded to $50, never under $300 (as the server sets it). */
export const twinBudget = (pp: number): number => Math.max(300, Math.round((pp || 3000) / 3 / 50) * 50);

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/**
 * "Find a cheaper twin": a quiet card beside the cost, and the sheet that says what carries over before anything
 * starts. Starting plans a new trip in the traveler's list; signed out, it goes through sign-in and comes back here
 * with the sheet open.
 */
export function TwinCard({ post, signedIn }: { post: PostDetail; signedIn: boolean }) {
  const router = useRouter();
  const s = post.summary;
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const back = `/share/${encodeURIComponent(post.shareToken)}?twin=1`;

  // back from sign-in with ?twin=1: open the sheet once, and drop the flag so a reload does not open it again
  useEffect(() => {
    if (!signedIn) return;
    const url = new URL(window.location.href);
    if (url.searchParams.get("twin") !== "1") return;
    url.searchParams.delete("twin");
    window.history.replaceState(window.history.state, "", url.pathname + url.search + url.hash);
    setOpen(true);
  }, [signedIn]);

  const pp = perPerson(s);
  const target = s.cost.perPerson > 0 ? formatMoney(twinBudget(s.cost.perPerson), s.cost.currency) : null;
  const month = s.start ? MONTHS[Number(s.start.slice(5, 7)) - 1] : null;
  const from = s.origin ? (airportByCode(s.origin)?.city ? `${airportByCode(s.origin)!.city} (${s.origin.toUpperCase()})` : s.origin) : null;
  const feel = [...s.highlights.slice(0, 2), s.pace ? `a ${s.pace} pace` : null].filter(Boolean) as string[];
  const keeps = [
    `${plural(s.nights, "night")}${s.travelers.adults + s.travelers.children <= 1 ? ", solo" : ` for ${travelersText(s)}`}`,
    from ? `Leaving from ${from}` : null,
    month ? `Around the same time of year, in ${month}` : null,
    feel.length ? `The same feel: ${feel.join(", ")}` : "The same pace and kind of days",
  ].filter(Boolean) as string[];

  const start = async () => {
    setBusy(true);
    setError(null);
    const r = await startTwin(post.id);
    if (!r.ok) { setBusy(false); setError(r.error); return; }
    router.push(`/trips/${encodeURIComponent(r.data.tripId)}`);
  };

  const trigger = "inline-flex h-11 items-center gap-2 rounded-full border border-line-strong px-4 text-[14px] font-semibold transition-colors hover:bg-sunken desk:h-10";
  return (
    <div className="mt-4 rounded-[22px] border border-dashed border-line-strong px-4 py-4 desk:px-5" data-testid="twin-card">
      <p className="eyebrow mb-1.5">Budget twin</p>
      <p className="font-display text-[24px] leading-[1.05]">Like the feel, not the price?</p>
      <p className="mt-1.5 text-[13.5px] leading-relaxed text-ink-2">The same shape and pace somewhere that costs about a third{target ? <>, around <b className="font-semibold text-ink tnum">{target}</b> per person</> : null}.</p>
      {signedIn ? (
        <button type="button" onClick={() => setOpen(true)} className={`mt-3 ${trigger}`} data-testid="twin-open"><Scale size={15} aria-hidden />Find a cheaper twin</button>
      ) : (
        <Link href={loginHref(back)} className={`mt-3 ${trigger}`} data-testid="twin-open"><Scale size={15} aria-hidden />Find a cheaper twin</Link>
      )}

      <Panel
        open={open} onClose={() => { if (!busy) setOpen(false); }} eyebrow="Budget twin" title="Find a cheaper twin" testId="twin-sheet"
        footer={
          <div className="flex gap-2">
            <Button variant="outline" size="lg" className="flex-1" disabled={busy} onClick={() => setOpen(false)}>Not now</Button>
            <Button variant="primary" size="lg" className="flex-1" disabled={busy} onClick={() => void start()} data-testid="twin-start">{busy ? "Starting…" : "Plan the twin"}</Button>
          </div>
        }
      >
        <p className="text-[16px] leading-relaxed text-ink">We&apos;ll plan a trip with the same feel somewhere that costs about a third.</p>

        {pp && target ? (
          <div className="mt-4 grid grid-cols-2 overflow-hidden rounded-[18px] border border-line bg-surface">
            <div className="px-4 py-3">
              <p className="eyebrow !text-[9.5px]">This trip</p>
              <p className="mt-1 font-display text-[26px] leading-none tnum text-ink-2">{pp}</p>
              <p className="mt-1 text-[11.5px] text-ink-3">per person, planned</p>
            </div>
            <div className="border-l border-dashed border-line bg-accent-soft/50 px-4 py-3">
              <p className="eyebrow !text-[9.5px] !text-accent-deep">The twin</p>
              <p className="mt-1 font-display text-[26px] leading-none tnum">~{target}</p>
              <p className="mt-1 text-[11.5px] text-ink-3">per person, flights included</p>
            </div>
          </div>
        ) : null}

        <p className="eyebrow mb-2 mt-5">What carries over</p>
        <ul className="space-y-2">
          {keeps.map((k) => (
            <li key={k} className="flex items-start gap-2.5 text-[14px] leading-snug text-ink-2">
              <span className="mt-px grid size-5 shrink-0 place-items-center rounded-full bg-ok-soft text-ok" aria-hidden><Check size={12} strokeWidth={3} /></span>{k}
            </li>
          ))}
        </ul>
        <p className="mt-5 text-[13px] leading-relaxed text-ink-3">It lands in your trips as a new plan, somewhere else. The budget is a target, not a quote: you see real prices as it plans, and nothing is booked until you choose to.</p>
        {error ? <p className="mt-4 rounded-2xl bg-bad-soft px-4 py-3 text-[14px] text-bad" role="alert">{error}</p> : null}
      </Panel>
    </div>
  );
}
