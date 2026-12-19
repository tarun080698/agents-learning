"use client";

import type { GroupShare, GroupSplit } from "@trip/protocol";
import { Check, Info, RotateCcw } from "lucide-react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { TestModeLabel } from "@/components/social/CommerceBits";
import { Button } from "@/components/ui/Button";
import { Pill } from "@/components/ui/Bits";
import { useToast } from "@/components/ui/Toast";
import { cn } from "@/lib/cn";
import { relativeTime, shortDate } from "@/lib/format";
import { money } from "@/lib/social/commerce";
import { fetchTripSplits, settleShare } from "@/lib/social/commerceTrip";
import { useSlow } from "./hooks";
import { firstName, SHARE_LABEL, SHARE_TONE, shareActions, shareName, splitSummary, type ShareAction } from "./logic";

export interface TripSplits {
  splits: GroupSplit[] | null;
  error: string | null;
  reload: () => Promise<void>;
  /** Swap in a split the server just sent back. */
  put: (split: GroupSplit) => void;
}

/** A trip's splits, newest order first. `refreshKey` changes when something that affects them did (an order was paid or cancelled). */
export function useTripSplits(tripId: string, refreshKey: string | number | null = null): TripSplits {
  const [splits, setSplits] = useState<GroupSplit[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const seq = useRef(0);
  const reload = useCallback(async () => {
    const n = ++seq.current;
    const r = await fetchTripSplits(tripId);
    if (n !== seq.current) return;
    if (r.ok) { setSplits(r.data.splits); setError(null); } else { setError(r.error); setSplits((s) => s ?? []); }
  }, [tripId]);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- refreshKey is the trigger, not a value read here
  useEffect(() => { void reload(); }, [reload, refreshKey]);
  const put = useCallback((split: GroupSplit) => setSplits((list) => (list ?? []).map((s) => (s.orderId === split.orderId ? split : s))), []);
  return { splits, error, reload, put };
}

function Initial({ share }: { share: GroupShare }) {
  return (
    <span className="grid size-9 shrink-0 place-items-center rounded-full bg-sunken font-display text-[17px] leading-none text-ink-2" aria-hidden>
      {shareName(share).replace(/^@/, "").charAt(0).toUpperCase()}
    </span>
  );
}

const BAR: Partial<Record<GroupShare["status"], string>> = { confirmed: "bg-ok", waived: "bg-ok/45", marked_paid: "bg-info", owed: "bg-line-strong" };

/** The members' shares as one bar: settled, said paid, still owed. Decoration; the numbers are in the headline. */
function ShareBar({ split }: { split: GroupSplit }) {
  const members = split.shares.filter((s) => s.role === "member" && s.status !== "void" && s.amount.minor > 0);
  const sum = members.reduce((n, s) => n + s.amount.minor, 0);
  if (sum <= 0) return null;
  return (
    <div className="flex h-1.5 gap-0.5 overflow-hidden rounded-full" aria-hidden>
      {members.map((s) => <span key={s.userId} className={cn("block h-full", BAR[s.status] ?? "bg-line-strong")} style={{ width: `${(s.amount.minor / sum) * 100}%` }} />)}
    </div>
  );
}

/** The line at the top of a split: what the viewer should know first. */
function headline(split: GroupSplit, orgName: string): { title: string; body: string } {
  const sum = splitSummary(split);
  const you = sum.yourShare;
  const total = money(split.total);
  if (sum.cancelled) return { title: "Booking cancelled", body: "Nothing is owed on this one." };
  if (split.you.role === "member" && you) {
    const amount = money(you.amount);
    switch (you.status) {
      case "owed": return { title: `You owe ${orgName} ${amount}`, body: `${orgName} paid ${total} for everyone. Pay them back directly, then mark it paid here.` };
      case "marked_paid": return { title: "Waiting for a thumbs up", body: `You said you paid ${orgName} ${amount}. They confirm it when it arrives.` };
      case "confirmed": return { title: "You're all settled", body: `${orgName} confirmed your ${amount}.` };
      case "waived": return { title: "Nothing to pay", body: `${orgName} covered your share.` };
      default: break;
    }
  }
  if (split.you.role === "organizer") {
    if (sum.complete) return { title: "Everyone's settled", body: `You paid ${total} for the group, and it's all squared.` };
    const left = sum.owed + sum.waiting;
    return { title: `${money(split.outstanding)} still to come`, body: `You paid ${total}. ${left} of ${sum.members} ${sum.members === 1 ? "traveler hasn't" : "travelers haven't"} settled up.` };
  }
  return { title: "Cost split", body: `${orgName} paid ${money(split.total)} for everyone.` };
}

function ShareRow({ split, share, orgName, busy, onAct }: { split: GroupSplit; share: GroupShare; orgName: string; busy: string | null; onAct: (a: ShareAction) => void }) {
  const isYou = share.userId === split.you.userId;
  const organizerView = split.you.role === "organizer";
  const actions = shareActions(split, share, orgName);
  const [asking, setAsking] = useState<ShareAction | null>(null);
  const label = share.status === "owed" ? `Owes ${organizerView ? "you" : orgName}` : SHARE_LABEL[share.status];
  const dim = share.status === "void";
  const sub = share.status === "marked_paid" && share.markedAt ? `Said paid ${relativeTime(share.markedAt)}`
    : share.status === "confirmed" && share.confirmedAt ? `Confirmed ${relativeTime(share.confirmedAt)}` : null;
  const name = shareName(share);

  return (
    <li className={cn("px-4 py-3.5", dim && "opacity-60")} data-testid="split-row" data-user={share.userId} data-status={share.status}>
      <div className="flex items-center gap-3">
        <Initial share={share} />
        <div className="min-w-0 flex-1">
          <p className="truncate text-[15px] font-semibold leading-snug">{name}{isYou ? <span className="font-normal text-ink-3"> (you)</span> : null}{share.role === "organizer" && !isYou ? <span className="font-normal text-ink-3"> · organizer</span> : null}</p>
          <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1">
            <Pill tone={SHARE_TONE[share.status]} className="!px-2 !py-0.5 !text-[11.5px]">{label}</Pill>
            {sub ? <span className="text-[12px] text-ink-3">{sub}</span> : null}
          </div>
        </div>
        <p className={cn("shrink-0 font-mono text-[15px] font-medium tnum", share.status === "waived" && "text-ink-3 line-through")}>{money(share.amount, { exact: true })}</p>
      </div>
      {actions.length > 0 ? (
        <div className="mt-2.5 flex flex-wrap items-center gap-2 pl-12">
          {asking ? (
            <div className="flex w-full flex-wrap items-center gap-2" role="group" aria-label={`Let ${firstName(share)} off ${money(share.amount)}`}>
              <p className="w-full text-[13px] text-ink-2 min-[520px]:w-auto">Let {firstName(share)} off {money(share.amount)}? You can reopen it later.</p>
              <Button variant="solid" className="max-desk:h-11" disabled={busy != null} onClick={() => { onAct(asking); setAsking(null); }}>Yes, let it go</Button>
              <Button variant="outline" className="max-desk:h-11" onClick={() => setAsking(null)}>Keep it</Button>
            </div>
          ) : actions.map((a) => (
            <Button
              key={a.action} variant={a.tone === "primary" ? "solid" : "outline"} className="max-desk:h-11"
              icon={a.action === "reopen" || a.action === "unpaid" ? <RotateCcw size={14} /> : a.tone === "primary" ? <Check size={14} strokeWidth={3} /> : undefined}
              disabled={busy != null} aria-label={isYou || organizerView ? `${a.label}${isYou ? "" : `: ${name}`}` : a.label}
              onClick={() => (a.confirm ? setAsking(a) : onAct(a))} data-testid={`split-${a.action}`}
            >
              {busy === `${a.userId}:${a.action}` ? "Saving…" : a.label}
            </Button>
          ))}
        </div>
      ) : null}
    </li>
  );
}

/** One paid order on a group trip: who owes whom, and each share's state. */
export function SplitCard({ split, demo, onChange, highlighted, className }: { split: GroupSplit; demo?: boolean; onChange: (s: GroupSplit) => void; highlighted?: boolean; className?: string }) {
  const toast = useToast();
  const ref = useRef<HTMLElement>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const orgShare = split.shares.find((s) => s.role === "organizer");
  const orgName = orgShare ? firstName(orgShare) : "The organizer";
  const head = useMemo(() => headline(split, orgName), [split, orgName]);
  const sum = splitSummary(split);
  const hid = `split-h-${split.orderId}`;

  useEffect(() => { if (highlighted) ref.current?.scrollIntoView({ block: "center", behavior: "smooth" }); }, [highlighted]);

  const act = async (a: ShareAction) => {
    setBusy(`${a.userId}:${a.action}`); setError(null);
    const r = await settleShare(split.orderId, { action: a.action, ...(a.userId !== split.you.userId ? { userId: a.userId } : {}) });
    setBusy(null);
    if (!r.ok) { setError(r.error); if (r.code === "bad_state") void fetchTripSplits(split.tripId ?? "").then((x) => { if (x.ok) { const fresh = x.data.splits.find((s) => s.orderId === split.orderId); if (fresh) onChange(fresh); } }); return; }
    onChange(r.data);
    toast.ok(
      a.action === "paid" ? `Marked paid. ${orgName} will confirm it.`
        : a.action === "unpaid" ? "Back to unpaid."
          : a.action === "confirm" ? "Marked as received."
            : a.action === "waive" ? "Share let go."
              : "Reopened.",
    );
  };

  return (
    <section
      ref={ref} aria-labelledby={hid} data-testid="group-split" data-order={split.orderId} data-order-status={split.orderStatus}
      className={cn("overflow-hidden rounded-[22px] border bg-surface shadow-card transition-shadow", highlighted ? "border-accent shadow-[0_0_0_1px_var(--accent)]" : "border-line", className)}
    >
      <div className="space-y-3 p-4 desk:p-5">
        <div className="flex flex-wrap items-center gap-2">
          <p className="eyebrow">Cost split · {shortDate(split.createdAt)}</p>
          {demo ? <TestModeLabel className="!px-2 !py-0.5 !text-[10px]" /> : null}
        </div>
        <div>
          <h2 id={hid} className="font-display text-[28px] leading-[1.05] tnum desk:text-[32px]" data-testid="split-headline">{head.title}</h2>
          <p className="mt-1 max-w-[56ch] text-[14px] leading-snug text-ink-2">{head.body}</p>
        </div>
        {!sum.cancelled ? <ShareBar split={split} /> : null}
      </div>

      <ul className="divide-y divide-line border-t border-line" aria-label="Shares">
        {split.shares.map((s) => <ShareRow key={s.userId} split={split} share={s} orgName={orgName} busy={busy} onAct={(a) => void act(a)} />)}
      </ul>

      <AnimatePresence initial={false}>
        {error ? (
          <motion.p
            key="err" role="alert" className="border-t border-bad/25 bg-bad-soft px-4 py-3 text-[13.5px] text-ink desk:px-5"
            initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.15 }}
          >
            {error}
          </motion.p>
        ) : null}
      </AnimatePresence>

      <p className="flex items-start gap-2 border-t border-line bg-paper/50 px-4 py-3 text-[12.5px] leading-snug text-ink-3 desk:px-5" data-testid="split-note">
        <Info size={14} className="mt-0.5 shrink-0" aria-hidden />{split.note}
      </p>
    </section>
  );
}

/**
 * The cost split for a group trip: every paid order's shares for the organizer, the member's own share for a member.
 * Renders nothing on a trip that has no split (and no `emptyHint`), so it can sit anywhere on a trip page.
 */
export function GroupSplitSection({ tripId, orderId, refreshKey, demo, emptyHint, highlightOrder, title = "Splitting the cost", className, pollMs, onCount }: {
  tripId: string;
  /** Show only this order's split. */
  orderId?: string;
  refreshKey?: string | number | null;
  demo?: boolean;
  /** Shown when there is no split yet (a locked group trip that has not been booked). */
  emptyHint?: string;
  highlightOrder?: string | null;
  title?: string;
  className?: string;
  /** Look again this often while the tab is visible (a member waiting for a confirmation). */
  pollMs?: number;
  /** How many bookings are split, not counting cancelled ones, each time the list loads. */
  onCount?: (n: number) => void;
}) {
  const { splits, error, reload, put } = useTripSplits(tripId, refreshKey ?? null);
  useEffect(() => {
    if (splits) onCount?.(splits.filter((s) => (orderId ? s.orderId === orderId : true) && !splitSummary(s).cancelled).length);
  }, [splits, orderId, onCount]);
  const reduce = useReducedMotion();
  const [all, setAll] = useState(false);
  const slow = useSlow(splits == null);

  useEffect(() => {
    if (!pollMs) return;
    const t = setInterval(() => { if (document.visibilityState === "visible") void reload(); }, pollMs);
    return () => clearInterval(t);
  }, [pollMs, reload]);

  const shown = useMemo(() => {
    const list = (splits ?? []).filter((s) => (orderId ? s.orderId === orderId : true));
    return all || list.length <= 3 ? list : list.slice(0, 3);
  }, [splits, orderId, all]);
  const total = (splits ?? []).filter((s) => (orderId ? s.orderId === orderId : true)).length;

  if (splits == null) return slow ? <div className={cn("skeleton h-44 rounded-[22px]", className)} role="status" aria-label="Loading the cost split" /> : null;
  if (error && total === 0) {
    return (
      <div className={cn("flex items-center justify-between gap-3 rounded-[22px] border border-dashed border-line-strong px-4 py-3.5 text-[14px] text-ink-2", className)} role="alert" data-testid="split-error">
        <span>{error}</span>
        <button type="button" onClick={() => void reload()} className="inline-flex h-11 shrink-0 items-center rounded-full border border-line-strong px-4 text-[13.5px] font-semibold hover:bg-sunken desk:h-10">Try again</button>
      </div>
    );
  }
  if (total === 0) {
    return emptyHint ? (
      <div className={cn("rounded-[22px] border border-dashed border-line-strong px-5 py-6 text-center", className)} data-testid="split-empty">
        <p className="font-display text-[22px]">Nothing to settle yet</p>
        <p className="mx-auto mt-1 max-w-[46ch] text-[14px] text-ink-2">{emptyHint}</p>
      </div>
    ) : null;
  }
  return (
    <section className={cn("space-y-3", className)} aria-label={title} data-testid="group-splits">
      {title ? <h2 className="px-1 font-display text-[28px] leading-tight desk:text-[30px]">{title}</h2> : null}
      <AnimatePresence initial={false}>
        {shown.map((s) => (
          <motion.div key={s.orderId} layout={!reduce} initial={reduce ? false : { opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}>
            <SplitCard split={s} demo={demo} onChange={put} highlighted={highlightOrder === s.orderId} />
          </motion.div>
        ))}
      </AnimatePresence>
      {total > 3 && !all ? <Button variant="outline" className="max-desk:h-11" onClick={() => setAll(true)}>Show {total - 3} older</Button> : null}
    </section>
  );
}
