"use client";

import type { Card, CardPayload, GroupState, TripOption, TripView } from "@trip/protocol";
import { Check, LogOut, Vote } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";
import { GroupSplitSection } from "@/components/commerce/GroupSplit";
import { AppHeader } from "@/components/home/AppHeader";
import { Avatar } from "@/components/social/Bits";
import { FaceStack, GroupProvider, VoteTally, firstNames, useGroup } from "@/components/social/group/GroupContext";
import { splitByWeight } from "@/components/social/group/GroupSheet";
import { Panel } from "@/components/social/Panel";
import { Button } from "@/components/ui/Button";
import { Photo } from "@/components/ui/Photo";
import { useToast } from "@/components/ui/Toast";
import { ROLE_LABEL, optionPhoto, optionSummary } from "@/lib/cards";
import { cn } from "@/lib/cn";
import { dateRange, dayColor, isLockedStatus, plural, shortTitle, statusLabel } from "@/lib/format";
import { formatMoney } from "@/lib/money";
import { fetchGroupView, removeMember } from "@/lib/social/api";
import { useCommerceConfig } from "@/lib/social/commerce";

type Options = Extract<CardPayload, { type: "options" }>;
type Duel = Extract<CardPayload, { type: "duel" }>;

const BASIS: Record<string, string> = { per_night: "a night", per_person: "a person", total: "in all" };
function priceOf(o: TripOption): string | null {
  const p = (o.data as { price?: { amount: number; currency: string; basis: string } | null }).price;
  return p && p.amount > 0 ? `${formatMoney(p.amount, p.currency)} ${BASIS[p.basis] ?? ""}`.trim() : null;
}

/** One open choice: the options side by side, each with a vote button and who voted for it. */
function OptionsVote({ card, payload, view, onError }: { card: Card; payload: Options; view: TripView; onError: (m: string) => void }) {
  const group = useGroup();
  const target = `slot:${payload.slotId}`;
  const mine = group?.tally(target)?.mine ?? null;
  const slot = view.slots.find((s) => s.slotId === payload.slotId);
  const options = payload.optionIds.map((id) => view.options[id]).filter((o): o is TripOption => o != null && o.status !== "rejected");
  const vote = async (id: string) => { const err = await group?.vote(target, id); if (err) onError(err); };
  return (
    <article className="rounded-[22px] border border-line bg-surface p-3.5 shadow-card desk:p-4" data-testid="vote-options" data-card={card.id}>
      <div className="mb-3 flex items-baseline justify-between gap-3 px-0.5">
        <h3 className="font-display text-[24px] leading-tight">{slot?.label ?? "Pick one"}</h3>
        <span className="text-[12.5px] text-ink-3">{mine ? "You voted" : "Vote for one"}</span>
      </div>
      <ul className="grid grid-cols-1 gap-2.5 desk:grid-cols-3">
        {options.map((o) => {
          const on = mine === o.id;
          const photo = optionPhoto(o);
          return (
            <li key={o.id} className={cn("flex overflow-hidden rounded-[18px] border bg-paper/50 desk:flex-col", on ? "border-accent shadow-[0_0_0_1px_var(--accent)]" : "border-line")}>
              <div className="relative w-[104px] shrink-0 self-stretch overflow-hidden desk:aspect-[16/10] desk:w-full">
                <Photo src={photo} alt="" seed={o.title} kind={o.data.kind === "stay" ? "stay" : "trip"} className="absolute inset-0" />
                {o.role ? <span className={cn("absolute left-2 top-2 rounded-full px-2 py-[3px] text-[10.5px] font-bold uppercase tracking-wider", o.id === payload.pickId ? "bg-accent text-accent-ink" : "bg-black/60 text-white backdrop-blur-sm")}>{ROLE_LABEL[o.role]}</span> : null}
              </div>
              <div className="flex min-w-0 flex-1 flex-col p-3">
                <h4 className="line-clamp-2 font-display text-[19px] leading-[1.12]">{o.title}</h4>
                <p className="mt-1 line-clamp-2 text-[12.5px] text-ink-2">{o.because ?? optionSummary(o)}</p>
                {priceOf(o) ? <p className="mt-1 text-[12.5px] font-semibold text-ink tnum">{priceOf(o)}</p> : null}
                <div className="mt-auto flex flex-wrap items-center gap-2 pt-2.5">
                  <button
                    type="button" onClick={() => void vote(o.id)} aria-pressed={on}
                    className={cn("inline-flex h-11 items-center gap-1.5 rounded-full px-4 text-[13.5px] font-semibold transition-[transform,background-color] duration-100 active:scale-[0.96] desk:h-9", on ? "bg-accent text-accent-ink" : "border border-line-strong bg-surface hover:border-ink")}
                    data-vote={o.id}
                  >
                    {on ? <Check size={14} strokeWidth={3} aria-hidden /> : <Vote size={14} aria-hidden />}{on ? "Voted" : "Vote"}
                  </button>
                  <VoteTally target={target} choice={o.id} />
                </div>
              </div>
            </li>
          );
        })}
      </ul>
    </article>
  );
}

/** A this-or-that: two photos, tap one to vote. */
function DuelVote({ card, payload, onError }: { card: Card; payload: Duel; onError: (m: string) => void }) {
  const group = useGroup();
  const target = `duel:${card.id}`;
  const mine = group?.tally(target)?.mine ?? null;
  const vote = async (k: "a" | "b") => { const err = await group?.vote(target, k); if (err) onError(err); };
  const side = (k: "a" | "b") => {
    const s = payload[k];
    const on = mine === k;
    return (
      <button type="button" onClick={() => void vote(k)} aria-pressed={on} className={cn("group relative block aspect-[4/5] w-full overflow-hidden rounded-[18px] text-left transition-transform duration-150 active:scale-[0.97] desk:aspect-[5/4]", on && "ring-[3px] ring-accent ring-offset-2 ring-offset-surface")}>
        <Photo src={s.image} alt="" seed={s.label} scrim className="absolute inset-0" iconSize={40} />
        {on ? <span className="absolute right-3 top-3 grid size-8 place-items-center rounded-full bg-accent text-accent-ink" aria-hidden><Check size={16} strokeWidth={3} /></span> : null}
        <span className="absolute inset-x-0 bottom-0 p-3.5 font-display text-[22px] leading-[1.05] text-white drop-shadow-sm desk:text-[28px]"><span className="sr-only">Vote for </span>{s.label}</span>
        <VoteTally target={target} choice={k} onPhoto className="absolute left-3 top-3" />
      </button>
    );
  };
  return (
    <article className="rounded-[22px] border border-line bg-surface p-3 shadow-card desk:p-4" data-testid="vote-duel">
      <div className="mb-2.5 flex items-center justify-between px-1"><span className="eyebrow">This or that</span><span className="text-[12px] text-ink-3">{mine ? "Tap again to take it back" : "Tap the one you prefer"}</span></div>
      <div className="relative grid grid-cols-2 gap-2.5 desk:gap-3">
        {side("a")}{side("b")}
        <span className="pointer-events-none absolute left-1/2 top-1/2 grid size-9 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full bg-surface font-display text-[15px] italic text-ink-2 shadow-card" aria-hidden>or</span>
      </div>
    </article>
  );
}

function Body({ tripId, fixtureView }: { tripId: string; fixtureView?: TripView }) {
  const group = useGroup();
  const toast = useToast();
  const router = useRouter();
  const config = useCommerceConfig();
  // A notification about a share opens this page with ?split=<order id>.
  const splitOrder = useSearchParams().get("split");
  const [view, setView] = useState<TripView | null>(fixtureView ?? null);
  const [failed, setFailed] = useState<{ status: number; message: string } | null>(null);
  const [leaving, setLeaving] = useState(false);
  const [busy, setBusy] = useState(false);
  // Once a booking is split, the real share below replaces the plan's estimate.
  const [splitCount, setSplitCount] = useState(0);

  const load = useCallback(async () => {
    const res = await fetchGroupView(tripId);
    if (!res.ok) { setFailed({ status: res.status, message: res.error }); return; }
    setFailed(null);
    setView(res.data);
  }, [tripId]);
  useEffect(() => {
    if (fixtureView) return;
    void load();
    const t = setInterval(() => { if (document.visibilityState === "visible") void load(); }, 45_000);
    return () => clearInterval(t);
  }, [load, fixtureView]);

  const state = group?.state ?? null;
  // The organizer has the Studio; this page is for the people they invited. A share link takes them to the checkout,
  // where they see everyone's share.
  useEffect(() => { if (state?.you.role === "organizer") router.replace(splitOrder ? `/trips/${tripId}/checkout` : `/trips/${tripId}`); }, [state, router, tripId, splitOrder]);

  const open = useMemo(() => (view ? view.feed.filter((c) => (c.payload.type === "options" && c.payload.chosenId == null && c.state === "shown") || (c.payload.type === "duel" && c.payload.picked == null && c.state === "shown")) : []), [view]);
  const decided = useMemo(() => (view ? view.slots.filter((s) => s.decision?.optionId && view.options[s.decision.optionId]).map((s) => ({ slot: s, option: view.options[s.decision!.optionId!]! })) : []), [view]);
  const days = useMemo(() => {
    if (!view) return [];
    const chosen = view.slots.find((s) => s.slotId === "days")?.decision?.optionId;
    const o = chosen ? view.options[chosen] : null;
    if (o?.data.kind === "days") return o.data.days;
    const card = [...view.feed].reverse().find((c) => c.payload.type === "day_plan");
    return card && card.payload.type === "day_plan" ? card.payload.days : [];
  }, [view]);

  const leave = async () => {
    if (!state) return;
    setBusy(true);
    const res = await removeMember(tripId, state.you.userId);
    setBusy(false);
    if (!res.ok) { toast.error(res.error); return; }
    toast.ok("You left the trip.");
    router.push("/trips");
  };

  if (failed) {
    const gone = failed.status === 404 || failed.status === 403;
    return (
      <main className="mx-auto grid max-w-[480px] place-items-center px-6 py-20 text-center" role="alert" data-testid="group-missing">
        <h1 className="font-display text-[36px] leading-[1.05]">{gone ? "You are not on this trip" : "The trip did not load"}</h1>
        <p className="mt-2 text-[15px] text-ink-2">{gone ? "Ask the organizer for an invite link, or check that you are signed in with the right account." : failed.message}</p>
        <div className="mt-5 flex justify-center gap-2">
          {!gone ? <Button variant="solid" className="max-desk:h-11" onClick={() => void load()}>Try again</Button> : null}
          <Link href="/trips" className="inline-flex h-11 items-center rounded-full border border-line-strong px-5 text-[14px] font-semibold desk:h-10">Your trips</Link>
        </div>
      </main>
    );
  }
  if (!view || !state) {
    return (
      <main className="mx-auto max-w-[880px] space-y-4 px-4 py-8 desk:py-12" role="status" aria-label="Loading the trip">
        <div className="skeleton h-5 w-40 rounded" /><div className="skeleton h-14 w-3/4 rounded-xl" /><div className="skeleton h-40 rounded-[22px]" /><div className="skeleton h-64 rounded-[22px]" />
      </main>
    );
  }

  const organizer = state.members.find((m) => m.role === "organizer")?.profile ?? null;
  const others = state.members.filter((m) => m.profile.userId !== state.you.userId).map((m) => m.profile);
  const dates = dateRange(view.trip.brief.dates.start, view.trip.brief.dates.end);
  const locked = isLockedStatus(view.trip.status);
  const parts = splitByWeight(Math.round(view.budget.total), state.members);
  const mineIndex = state.members.findIndex((m) => m.profile.userId === state.you.userId);
  const myPart = mineIndex >= 0 ? parts[mineIndex] ?? 0 : 0;
  const myWeight = state.members[mineIndex]?.shareWeight ?? 1;
  const orgName = organizer?.name.split(" ")[0] ?? "The organizer";

  return (
    <main className="mx-auto max-w-[880px] px-4 pb-20 pt-6 desk:pt-10" data-testid="member-trip" data-status={view.trip.status}>
      <p className="eyebrow mb-2">Planning with {orgName}</p>
      <h1 className="font-display text-[46px] leading-[0.98] tracking-[-0.02em] desk:text-[68px]">{shortTitle(view.trip.title, dates)}</h1>
      <p className="mt-2 text-[15px] text-ink-2">{[dates, statusLabel(view.trip.status, view.trip.version)].filter(Boolean).join(" · ")}</p>

      <div className="mt-5 grid gap-3 desk:grid-cols-[minmax(0,1fr)_280px]">
        <section className="flex items-center gap-3 rounded-[22px] border border-line bg-surface p-4 shadow-card" aria-label="Who is going">
          <FaceStack people={state.members.map((m) => m.profile)} size={40} max={5} />
          <p className="min-w-0 text-[14px] leading-snug text-ink-2">
            <b className="font-semibold text-ink">{plural(state.members.length, "traveler")}</b>
            {others.length ? <> · with {firstNames(others)}</> : null}
            <span className="block text-[12.5px] text-ink-3">You vote on what is open. {orgName} makes the final call.</span>
          </p>
        </section>
        <section className="rounded-[22px] border border-line bg-surface p-4 shadow-card" aria-labelledby="share-h">
          <h2 id="share-h" className="eyebrow">Your share</h2>
          {splitCount > 0 ? (
            <>
              <p className="mt-1 font-display text-[34px] leading-none">Booked</p>
              <p className="mt-1.5 text-[12.5px] leading-snug text-ink-3">Your real share, from the prices {orgName} paid, is below.</p>
            </>
          ) : (
            <>
              <p className="mt-1 font-display text-[34px] leading-none tnum">{myWeight <= 0 ? "Covered" : view.budget.total > 0 ? `≈ ${formatMoney(myPart, view.budget.currency)}` : "Not priced yet"}</p>
              <p className="mt-1.5 text-[12.5px] leading-snug text-ink-3">{myWeight <= 0 ? `${orgName} and the others cover your part.` : "From the plan's current total. Checkout splits the real prices the same way."}</p>
            </>
          )}
        </section>
      </div>

      <GroupSplitSection
        tripId={tripId} demo={config?.demo} highlightOrder={splitOrder} pollMs={60_000} className="mt-6" onCount={setSplitCount}
        emptyHint={locked ? `When ${orgName} books the stays, your share shows up here.` : undefined}
      />

      <section className="mt-9" aria-labelledby="open-h">
        <div className="mb-3 flex items-baseline justify-between">
          <h2 id="open-h" className="font-display text-[30px] leading-tight">Open votes</h2>
          {open.length ? <span className="text-[13px] text-ink-3">{plural(open.length, "choice")}</span> : null}
        </div>
        {open.length === 0 ? (
          <div className="rounded-[22px] border border-dashed border-line-strong px-5 py-8 text-center" data-testid="no-votes">
            <p className="font-display text-[24px]">{locked ? "The plan is locked" : "Nothing to vote on right now"}</p>
            <p className="mx-auto mt-1 max-w-[44ch] text-[14px] text-ink-2">{locked ? "Every choice is made. The plan is below." : `When ${orgName} has options to pick from, they show up here for everyone to vote on.`}</p>
          </div>
        ) : (
          <div className="space-y-4">
            {open.map((c) => c.payload.type === "options" ? <OptionsVote key={c.id} card={c} payload={c.payload} view={view} onError={toast.error} /> : c.payload.type === "duel" ? <DuelVote key={c.id} card={c} payload={c.payload} onError={toast.error} /> : null)}
          </div>
        )}
      </section>

      {decided.length > 0 ? (
        <section className="mt-9" aria-labelledby="decided-h">
          <h2 id="decided-h" className="mb-3 font-display text-[30px] leading-tight">Decided so far</h2>
          <ul className="divide-y divide-line rounded-[22px] border border-line bg-surface shadow-card">
            {decided.filter((d) => d.option.data.kind !== "days").map(({ slot, option }) => (
              <li key={slot.slotId} className="flex items-baseline gap-3 px-4 py-3">
                <span className="w-[34%] shrink-0 font-mono text-[11px] uppercase tracking-[0.1em] text-ink-3">{slot.label}</span>
                <span className="min-w-0 flex-1 text-[14.5px] leading-snug"><b className="font-semibold">{option.title}</b><span className="block text-[12.5px] text-ink-3">{optionSummary(option)}</span></span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {days.length > 0 ? (
        <section className="mt-9" aria-labelledby="days-h">
          <h2 id="days-h" className="mb-3 font-display text-[30px] leading-tight">Day by day</h2>
          <ol className="space-y-2.5">
            {days.map((d) => (
              <li key={d.index} className="flex gap-3 rounded-[18px] border border-line bg-surface p-3.5">
                <span className="grid size-10 shrink-0 place-items-center rounded-xl font-display text-[20px] text-white" style={{ background: dayColor(d.index) }} aria-hidden>{d.index + 1}</span>
                <span className="min-w-0"><b className="block font-display text-[19px] font-normal leading-tight">{d.title}</b><span className="mt-0.5 line-clamp-2 block text-[13px] text-ink-2">{d.summary}</span></span>
              </li>
            ))}
          </ol>
        </section>
      ) : null}

      <section className="mt-9 flex flex-wrap items-center justify-between gap-3 border-t border-line pt-5">
        <ul className="flex flex-wrap gap-2" aria-label="Travelers">
          {state.members.map((m) => (
            <li key={m.profile.userId} className="inline-flex items-center gap-2 rounded-full border border-line bg-surface py-1 pl-1 pr-3 text-[13px]">
              <Avatar person={m.profile} size={26} />{m.profile.name.split(" ")[0]}{m.role === "organizer" ? <span className="text-ink-3">· organizer</span> : null}
            </li>
          ))}
        </ul>
        <Button variant="quiet" icon={<LogOut size={15} />} className="text-bad max-desk:h-11" onClick={() => setLeaving(true)} data-testid="leave-trip">Leave trip</Button>
      </section>

      <Panel open={leaving} onClose={() => setLeaving(false)} title="Leave this trip?" testId="leave-confirm"
        footer={<div className="flex gap-2"><Button variant="outline" size="lg" className="flex-1" onClick={() => setLeaving(false)}>Stay</Button><Button variant="danger" size="lg" className="flex-1" disabled={busy} onClick={() => void leave()}>{busy ? "Leaving…" : "Leave"}</Button></div>}
      >
        <p className="pb-2 text-[15px] leading-relaxed text-ink-2">The trip drops off your list and you stop getting its updates. {orgName} can send you a new link if you change your mind.</p>
      </Panel>
    </main>
  );
}

/** A friend's view of a trip they joined: read-only, with a vote on everything that is still open. */
export function MemberTrip({ tripId, fixture }: { tripId: string; fixture?: { view: TripView; group: GroupState } }) {
  return (
    <div className="min-h-dvh">
      <AppHeader signedIn tab="trips" />
      <GroupProvider tripId={tripId} initial={fixture?.group ?? null} fixture={fixture != null}>
        <Body tripId={tripId} fixtureView={fixture?.view} />
      </GroupProvider>
    </div>
  );
}
