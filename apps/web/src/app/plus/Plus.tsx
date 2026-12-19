"use client";

import type { PlusStatus } from "@trip/protocol";
import { Check, CloudDownload, CreditCard, Crown, Info, Loader2, Lock, TrendingDown, Users, X, type LucideIcon } from "lucide-react";
import { motion, useReducedMotion } from "motion/react";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { AppHeader } from "@/components/home/AppHeader";
import { TestModeLabel } from "@/components/social/CommerceBits";
import { Pill } from "@/components/ui/Bits";
import { Button } from "@/components/ui/Button";
import { useToast } from "@/components/ui/Toast";
import { cn } from "@/lib/cn";
import { money } from "@/lib/social/commerce";
import { cancelPlus, fetchPlus, longDate, perInterval, plusPhase, plusPortal, resumePlus, safeRedirect, startPlus, type PlusPhase } from "@/lib/social/commerceAccount";

type Return = "confirming" | "confirmed" | "slow" | "cancelled" | null;
type Busy = "start" | "cancel" | "resume" | "portal" | null;

/** What each line of the offer means, in the order the server lists them. The server's own sentence is the heading. */
const FEATURE: { match: RegExp; icon: LucideIcon; detail: string; have: (p: PlusStatus) => boolean; free: string }[] = [
  { match: /price|watch/i, icon: TrendingDown, detail: "We check the stays on your upcoming trips and tell you when one gets cheaper.", have: (p) => p.entitlements.priceWatchLimit == null, free: "Without Plus, one upcoming trip is watched." },
  { match: /group/i, icon: Users, detail: "Plan together with friends and family. Everyone votes and sees the same plan.", have: (p) => p.entitlements.groupMax > 4, free: "Without Plus, a group is up to 4 travelers." },
  { match: /offline|signal/i, icon: CloudDownload, detail: "Save a locked trip to your phone. It opens on the plane, at the border, anywhere with no signal.", have: (p) => p.entitlements.offlineDossier, free: "Without Plus, the dossier needs a connection." },
];
const featureFor = (line: string) => FEATURE.find((f) => f.match.test(line));

const PHASE_CHIP: Record<PlusPhase, { label: string; tone: "ok" | "warn" | "neutral" | "bad" }> = {
  free: { label: "Not subscribed", tone: "neutral" },
  active: { label: "Active", tone: "ok" },
  ending: { label: "Set to end", tone: "warn" },
  past_due: { label: "Payment late", tone: "warn" },
  ended: { label: "Ended", tone: "neutral" },
  incomplete: { label: "Not finished", tone: "warn" },
};

function Notice({ tone, icon, children, onDismiss, testId }: { tone: "info" | "ok" | "warn" | "neutral"; icon: ReactNode; children: ReactNode; onDismiss?: () => void; testId?: string }) {
  const cls = { info: "border-info/25 bg-info-soft", ok: "border-ok/25 bg-ok-soft", warn: "border-warn/30 bg-warn-soft", neutral: "border-line bg-sunken" }[tone];
  return (
    <div className={cn("flex items-start gap-3 rounded-2xl border px-4 py-3.5 text-[14px] leading-snug", cls)} role="status" data-testid={testId}>
      <span className="mt-0.5 shrink-0" aria-hidden>{icon}</span>
      <div className="min-w-0 flex-1 text-ink">{children}</div>
      {onDismiss ? <button type="button" onClick={onDismiss} aria-label="Dismiss" className="tap -mr-1 grid size-7 shrink-0 place-items-center rounded-full text-ink-2 hover:bg-paper/60"><X size={14} aria-hidden /></button> : null}
    </div>
  );
}

/**
 * Studio Plus: what it adds, what the account has today, and the start, cancel and renew actions. Features are gated
 * by the server's `entitlements`; the subscription only decides which words and buttons show here.
 */
export function Plus({ guest, checkout }: { guest: boolean; checkout: "done" | "cancelled" | null }) {
  const toast = useToast();
  const reduce = useReducedMotion();
  const [state, setState] = useState<{ status: "loading" | "ready" | "error"; plus: PlusStatus | null; message?: string }>({ status: "loading", plus: null });
  const [isGuest, setIsGuest] = useState(guest);
  const [busy, setBusy] = useState<Busy>(null);
  const [confirming, setConfirming] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [ret, setRet] = useState<Return>(checkout === "done" ? "confirming" : checkout === "cancelled" ? "cancelled" : null);
  const keepRef = useRef<HTMLDivElement>(null);
  const plus = state.plus;

  const load = useCallback(async () => {
    setState((s) => ({ ...s, status: s.plus ? "ready" : "loading" }));
    const r = await fetchPlus();
    if (!r.ok) { setState((s) => ({ ...s, status: s.plus ? "ready" : "error", message: r.error })); return; }
    setState({ status: "ready", plus: r.data });
  }, []);

  useEffect(() => { void load(); }, [load]);

  // Back from Stripe: the webhook may land a moment after the browser does, so ask again until it has.
  useEffect(() => {
    if (checkout == null) return;
    window.history.replaceState(null, "", "/plus");
    if (checkout !== "done") return;
    let live = true;
    void (async () => {
      for (let i = 0; i < 15 && live; i++) {
        const r = await fetchPlus();
        if (!live) return;
        if (r.ok) {
          setState({ status: "ready", plus: r.data });
          if (r.data.entitlements.subscribed) { setRet("confirmed"); return; }
        }
        await new Promise((res) => setTimeout(res, 2000));
      }
      if (live) setRet("slow");
    })();
    return () => { live = false; };
  }, [checkout]);

  useEffect(() => { if (confirming) keepRef.current?.focus(); }, [confirming]);

  const start = async () => {
    setBusy("start"); setProblem(null);
    const r = await startPlus();
    setBusy(null);
    if (!r.ok) {
      if (r.code === "guest" || r.status === 403) { setIsGuest(true); return; }
      if (r.code === "already_plus") { void load(); }
      setProblem(r.error);
      return;
    }
    if (r.data.status === "pending") {
      const to = safeRedirect(r.data.url, window.location.origin);
      if (to) { window.location.assign(to); return; }
      setProblem("Checkout could not open. Nothing was charged. Try again.");
      return;
    }
    setState({ status: "ready", plus: r.data.plus });
    setRet(null);
    toast.ok(r.data.plus.demo ? "Studio Plus is on. Test mode: nothing was charged." : "Studio Plus is on. Thank you.");
  };

  const cancel = async () => {
    setBusy("cancel"); setProblem(null);
    const r = await cancelPlus();
    setBusy(null);
    if (!r.ok) { setProblem(r.error); return; }
    setConfirming(false);
    setState({ status: "ready", plus: r.data });
    toast.ok("Cancelled. You keep Plus until the end of the period.");
  };

  const resume = async () => {
    setBusy("resume"); setProblem(null);
    const r = await resumePlus();
    setBusy(null);
    if (!r.ok) { setProblem(r.error); return; }
    setState({ status: "ready", plus: r.data });
    toast.ok("Studio Plus is back on. It renews as before.");
  };

  const billing = async () => {
    setBusy("portal"); setProblem(null);
    const r = await plusPortal();
    if (!r.ok) { setBusy(null); setProblem(r.error); return; }
    const to = r.data.url ? safeRedirect(r.data.url, window.location.origin) : null;
    if (to) { window.location.assign(to); return; }
    setBusy(null);
    setProblem("A test subscription has no card to update.");
  };

  const rise = (i: number) => (reduce ? {} : { initial: { opacity: 0, y: 10 }, animate: { opacity: 1, y: 0 }, transition: { duration: 0.35, delay: 0.05 * i, ease: [0.22, 1, 0.36, 1] as const } });

  return (
    <div className="min-h-dvh">
      <AppHeader signedIn tab="you" />
      <main className="mx-auto w-full max-w-[1040px] px-4 pb-28 pt-6 desk:px-8 desk:pb-20 desk:pt-12" data-testid="plus" data-state={state.status}>
        <div className="grid gap-x-12 gap-y-8 desk:grid-cols-[minmax(0,1fr)_368px]">
          <div className="min-w-0">
            <p className="eyebrow mb-1.5 flex items-center gap-1.5"><Crown size={12} aria-hidden />Studio Plus</p>
            <h1 className="font-display text-[44px] leading-[0.98] tracking-[-0.02em] desk:text-[64px]">More room <span className="italic">to plan</span></h1>
            <p className="mt-3 max-w-[52ch] text-[16px] leading-relaxed text-ink-2">
              {plus ? <>Studio Plus is {money(plus.price)} {perInterval(plus.interval)}. </> : null}It keeps an eye on every trip you have coming up, makes room for bigger groups, and keeps your dossier with you when there is no signal.
            </p>

            <div className="mt-6 space-y-3" aria-live="polite">
              {ret === "confirming" ? <Notice tone="info" icon={<Loader2 size={17} className={reduce ? "" : "animate-spin"} />} testId="plus-return">Confirming your payment with Stripe. This takes a few seconds.</Notice> : null}
              {ret === "confirmed" ? <Notice tone="ok" icon={<Check size={17} />} testId="plus-return" onDismiss={() => setRet(null)}><b className="font-semibold">You have Studio Plus.</b> Thank you. It is on for your whole account now.</Notice> : null}
              {ret === "slow" ? <Notice tone="warn" icon={<Info size={17} />} testId="plus-return" onDismiss={() => setRet(null)}><b className="font-semibold">We have not heard back from Stripe yet.</b> If you paid, Plus switches on as soon as they confirm. Check back in a minute.</Notice> : null}
              {ret === "cancelled" ? <Notice tone="neutral" icon={<Info size={17} />} testId="plus-return" onDismiss={() => setRet(null)}><b className="font-semibold">Checkout cancelled.</b> You were not charged.</Notice> : null}
              {plus && !plus.entitlements.enforced ? (
                <Notice tone="info" icon={<Info size={17} className="text-info" />} testId="plus-everyone">
                  <b className="font-semibold">Everyone has these for now.</b> We have not switched on Studio Plus limits yet, so every account already gets everything below at no charge. Subscribing today does not unlock anything extra.
                </Notice>
              ) : null}
            </div>

          </div>

          <aside className="min-w-0 desk:sticky desk:top-6 desk:col-start-2 desk:row-span-2 desk:row-start-1 desk:self-start" aria-label="Your subscription">
            {plus ? (
              <PurchaseCard
                plus={plus} guest={isGuest} busy={busy} confirming={confirming} problem={problem} keepRef={keepRef}
                onStart={() => void start()} onAskCancel={() => { setProblem(null); setConfirming(true); }} onKeep={() => setConfirming(false)} onCancel={() => void cancel()}
                onResume={() => void resume()} onBilling={() => void billing()}
              />
            ) : state.status === "loading" ? <div className="skeleton h-72 rounded-[24px]" aria-hidden /> : null}
            {plus ? <p className="mt-4 px-1 text-[13px] leading-relaxed text-ink-3"><Link href="/trips" className="inline-flex min-h-11 items-center underline decoration-line-strong underline-offset-2 hover:text-ink">Back to your trips</Link></p> : null}
          </aside>

          <div className="min-w-0 desk:col-start-1 desk:row-start-2">
            {state.status === "loading" ? (
              <div className="mt-0 space-y-3" role="status" aria-label="Loading Studio Plus">
                <div className="skeleton h-28 rounded-[22px]" /><div className="skeleton h-28 rounded-[22px]" /><div className="skeleton h-28 rounded-[22px]" />
              </div>
            ) : null}

            {state.status === "error" ? (
              <div className="mt-0 rounded-[22px] border border-line bg-surface p-6 text-center shadow-card" role="alert">
                <p className="text-[15px] text-ink-2">{state.message}</p>
                <Button variant="solid" className="mt-3 max-desk:h-11" onClick={() => void load()}>Try again</Button>
              </div>
            ) : null}

            {plus ? (
              <section aria-labelledby="plus-includes">
                <h2 id="plus-includes" className="eyebrow mb-2 px-1">What Plus includes</h2>
                <ul className="space-y-3">
                  {plus.features.map((line, i) => {
                    const f = featureFor(line);
                    const Icon = f?.icon ?? Check;
                    const have = f ? f.have(plus) : plus.entitlements.plus;
                    return (
                      <motion.li key={line} {...rise(i)} className="flex items-start gap-4 rounded-[22px] border border-line bg-surface p-4 shadow-card desk:p-5" data-testid="plus-feature" data-have={have}>
                        <span className="grid size-11 shrink-0 place-items-center rounded-full bg-accent-soft text-accent-deep"><Icon size={19} aria-hidden /></span>
                        <div className="min-w-0 flex-1">
                          <span className="mb-1.5 inline-flex desk:hidden"><span className={cn("inline-flex shrink-0 items-center gap-1 rounded-full px-2.5 py-1 text-[11.5px] font-bold uppercase tracking-wider", have ? "bg-ok-soft text-ok" : "bg-sunken text-ink-2")}>
                          {have ? <><Check size={12} aria-hidden />You have it</> : "Plus only"}
                        </span></span>
                          <h3 className="font-display text-[24px] leading-tight">{line}</h3>
                          {f ? <p className="mt-1 text-[14.5px] leading-relaxed text-ink-2">{f.detail}</p> : null}
                          {f ? <p className="mt-1.5 text-[13px] text-ink-3">{f.free}</p> : null}
                        </div>
                        <span className="mt-1 max-desk:hidden"><span className={cn("inline-flex shrink-0 items-center gap-1 rounded-full px-2.5 py-1 text-[11.5px] font-bold uppercase tracking-wider", have ? "bg-ok-soft text-ok" : "bg-sunken text-ink-2")}>
                          {have ? <><Check size={12} aria-hidden />You have it</> : "Plus only"}
                        </span></span>
                      </motion.li>
                    );
                  })}
                </ul>
              </section>
            ) : null}
          </div>

        </div>
      </main>
    </div>
  );
}

function PurchaseCard({ plus, guest, busy, confirming, problem, keepRef, onStart, onAskCancel, onKeep, onCancel, onResume, onBilling }: {
  plus: PlusStatus; guest: boolean; busy: Busy; confirming: boolean; problem: string | null; keepRef: React.RefObject<HTMLDivElement | null>;
  onStart: () => void; onAskCancel: () => void; onKeep: () => void; onCancel: () => void; onResume: () => void; onBilling: () => void;
}) {
  const phase = plusPhase(plus);
  const sub = plus.subscription;
  const until = longDate(sub?.currentPeriodEnd);
  const chip = PHASE_CHIP[phase];
  const inForce = plus.entitlements.subscribed;
  const onStripe = sub?.provider === "stripe" && phase !== "free" && phase !== "incomplete";
  const startLabel = phase === "ended" ? "Renew Studio Plus" : phase === "incomplete" ? "Try again" : "Get Studio Plus";
  const testLine = plus.mode === "mock"
    ? "Test mode. No card is needed and nothing is charged."
    : "Test mode. You pay on Stripe's page with a test card. Nothing is really charged.";

  return (
    <section className="rounded-[24px] border border-line bg-surface p-5 shadow-pop desk:p-6" aria-labelledby="plus-card-h" data-testid="plus-card" data-phase={phase}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="plus-card-h" className="eyebrow">Your plan</h2>
        <Pill tone={chip.tone} className="!py-0.5 text-[11.5px]" >{chip.label}</Pill>
      </div>

      <p className="mt-3 flex items-baseline gap-2">
        <span className="font-display text-[64px] leading-none tnum">{money(plus.price)}</span>
        <span className="text-[15px] text-ink-2">{perInterval(plus.interval)}</span>
      </p>
      {plus.demo ? <TestModeLabel className="mt-3" /> : null}

      {inForce ? (
        <dl className="mt-5 divide-y divide-line border-y border-line text-[14px]" data-testid="plus-details">
          <div className="flex items-baseline justify-between gap-3 py-2.5"><dt className="text-ink-2">Status</dt><dd className="font-semibold">{phase === "ending" ? "Cancelled" : phase === "past_due" ? "Payment late" : sub?.status === "trialing" ? "Trial" : "Active"}</dd></div>
          {until ? <div className="flex items-baseline justify-between gap-3 py-2.5"><dt className="text-ink-2">{phase === "ending" ? "Plus ends" : "Renews"}</dt><dd className="font-semibold tnum" data-testid="plus-until">{until}</dd></div> : null}
          <div className="flex items-baseline justify-between gap-3 py-2.5"><dt className="text-ink-2">Billing</dt><dd className="text-right font-semibold">{sub?.provider === "mock" ? "Test subscription" : "Stripe"}</dd></div>
        </dl>
      ) : null}

      {phase === "ended" && until ? <p className="mt-4 text-[14px] leading-snug text-ink-2">Your Studio Plus ended on {until}.</p> : null}
      {phase === "incomplete" ? <p className="mt-4 text-[14px] leading-snug text-ink-2">The last checkout was not finished, so you were not charged. You can start again.</p> : null}
      {phase === "past_due" ? <p className="mt-4 rounded-xl bg-warn-soft px-3.5 py-2.5 text-[13.5px] leading-snug text-ink" role="note">Your last payment did not go through. Stripe will try the card again. You keep Plus in the meantime.</p> : null}
      {phase === "ending" ? <p className="mt-4 text-[14px] leading-snug text-ink-2">You will not be charged again. You keep Plus until {until || "the end of the period"}. Changed your mind? Keep it, and it renews as before.</p> : null}

      {guest ? (
        <div className="mt-5 rounded-2xl border border-line bg-paper/60 p-4" data-testid="plus-guest">
          <p className="flex items-center gap-2 text-[15px] font-semibold"><Lock size={15} aria-hidden />Sign in to subscribe</p>
          <p className="mt-1 text-[13.5px] leading-snug text-ink-2">Studio Plus belongs to an account, and a guest session is not one. Sign in or create an account, and your trips come with you.</p>
          <Link href="/login?next=%2Fplus" className="mt-3 inline-flex h-11 w-full items-center justify-center rounded-full bg-ink px-5 text-[14.5px] font-semibold text-paper hover:opacity-90">Sign in</Link>
        </div>
      ) : !inForce ? (
        <Button variant="primary" size="lg" className="mt-5 w-full" disabled={busy != null} onClick={onStart} data-testid="plus-start" aria-busy={busy === "start"}>
          {busy === "start" ? <><Loader2 size={16} className="animate-spin motion-reduce:animate-none" aria-hidden />Starting</> : startLabel}
        </Button>
      ) : phase !== "ending" ? (
        confirming ? (
          <div ref={keepRef} tabIndex={-1} className="mt-5 rounded-2xl border border-line-strong bg-paper/60 p-4 outline-none" role="group" aria-labelledby="plus-cancel-h" data-testid="plus-cancel-confirm">
            <p id="plus-cancel-h" className="text-[15px] font-semibold">Cancel Studio Plus?</p>
            <p className="mt-1 text-[13.5px] leading-snug text-ink-2">You keep Plus until {until || "the end of the period"}. Nothing is refunded for the rest of it, and you will not be charged again.</p>
            <div className="mt-3 flex flex-wrap gap-2">
              <Button variant="solid" className="max-desk:h-11" onClick={onKeep} disabled={busy != null}>Keep Plus</Button>
              <Button variant="danger" className="max-desk:h-11" onClick={onCancel} disabled={busy != null} data-testid="plus-cancel-yes">{busy === "cancel" ? "Cancelling" : "Yes, cancel it"}</Button>
            </div>
          </div>
        ) : (
          <Button variant="outline" size="lg" className="mt-5 w-full" onClick={onAskCancel} data-testid="plus-cancel">Cancel Studio Plus</Button>
        )
      ) : (
        <Button variant="primary" size="lg" className="mt-5 w-full" disabled={busy != null} onClick={onResume} data-testid="plus-resume" aria-busy={busy === "resume"}>
          {busy === "resume" ? <><Loader2 size={16} className="animate-spin motion-reduce:animate-none" aria-hidden />Turning it back on</> : "Keep Studio Plus"}
        </Button>
      )}

      {onStripe && !guest ? (
        <Button variant={phase === "past_due" ? "primary" : "quiet"} className={cn("mt-2 w-full max-desk:h-11", phase === "past_due" && "mt-3")} disabled={busy != null} onClick={onBilling} data-testid="plus-billing" aria-busy={busy === "portal"}>
          {busy === "portal" ? <Loader2 size={15} className="animate-spin motion-reduce:animate-none" aria-hidden /> : <CreditCard size={15} aria-hidden />}
          {phase === "past_due" ? "Update your card" : "Card and receipts"}
        </Button>
      ) : null}

      {problem ? <p className="mt-3 rounded-xl bg-bad-soft px-3.5 py-2.5 text-[13.5px] leading-snug text-bad" role="alert" data-testid="plus-problem">{problem}</p> : null}

      <ul className="mt-5 space-y-1.5 text-[13px] leading-snug text-ink-3">
        {plus.demo ? <li>{testLine}</li> : null}
        <li>Cancel any time. Plus stays until the end of the period you paid for, and you can take the cancellation back until then.</li>
        <li>No refund for the rest of the period.</li>
      </ul>
    </section>
  );
}
