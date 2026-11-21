"use client";

import { ArrowRight, ArrowUp, Building2, Plane, Sparkles, TrainFront, Umbrella, type LucideIcon } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { AppHeader } from "@/components/home/AppHeader";
import { TripCard } from "@/components/home/TripCard";
import { StudioShell } from "@/components/studio/Studio";
import { useToast } from "@/components/ui/Toast";
import { readRefusal } from "@/lib/apiError";
import { useHydrated } from "@/lib/useHydrated";
import { useTrips } from "@/lib/useTrips";

/** One example per kind of trip, so the first tap shows the range: short and near, family, many stops, far and brief. */
const EXAMPLES: { kind: string; icon: LucideIcon; prompt: string }[] = [
  { kind: "Weekend city break", icon: Building2, prompt: "A long weekend in Lisbon for two, food first" },
  { kind: "Family beach week", icon: Umbrella, prompt: "A beach week in the Algarve in July, two adults and two kids, easy days" },
  { kind: "Multi-city rail trip", icon: TrainFront, prompt: "Ten days by train: Vienna, Salzburg and Munich in early October" },
  { kind: "Long-haul, short trip", icon: Plane, prompt: "Vietnam from New York, 4 nights and 5 days" },
];
const PLACEHOLDERS = [
  "Vietnam, four nights, slow mornings…",
  "A long weekend in Lisbon for two, food first…",
  "A beach week with the kids in July…",
  "Vienna to Munich by train, ten days…",
  "Somewhere warm in February, under $1,500…",
  "Tokyo and Kyoto, first time, cherry blossom…",
];
export const PENDING_PROMPT_KEY = "pendingPrompt";

export function Home({ signedIn, initialPrompt, initialIdea = null }: { signedIn: boolean; initialPrompt: string | null; /** Prefills the box without sending (a link from an empty state). */ initialIdea?: string | null }) {
  const router = useRouter();
  const toast = useToast();
  const [text, setText] = useState(initialPrompt ?? initialIdea ?? "");
  const [launching, setLaunching] = useState<string | null>(null);
  const [ph, setPh] = useState(0);
  const input = useRef<HTMLTextAreaElement>(null);
  const started = useRef(false);
  const warmed = useRef(false);
  const trips = useTrips(signedIn);
  const hydrated = useHydrated();

  // Anything typed before the page became interactive is kept, not wiped by the first render.
  useEffect(() => {
    const typed = input.current?.value;
    if (typed) setText((t) => t || typed);
  }, []);

  // Someone is about to type: ask the crew to be ready, so the first reply is quick. Once per page load, signed in
  // only, and nothing waits on it or hears about it if it fails.
  const warm = useCallback(() => {
    if (!signedIn || warmed.current) return;
    warmed.current = true;
    try { void fetch("/api/warm", { method: "POST", keepalive: true }).catch(() => {}); } catch { /* optional */ }
  }, [signedIn]);
  // The box can already hold the caret when the page becomes interactive (autofocus), with no focus event to hear.
  useEffect(() => { if (input.current && document.activeElement === input.current) warm(); }, [warm]);

  useEffect(() => {
    // The placeholder walks through example ideas; it holds still once there is text, and for hidden tabs.
    const b = setInterval(() => { if (document.visibilityState === "visible" && !input.current?.value) setPh((p) => (p + 1) % PLACEHOLDERS.length); }, 3600);
    return () => clearInterval(b);
  }, []);

  const start = useCallback(async (raw: string) => {
    const prompt = raw.trim();
    if (!prompt || started.current) return;
    if (!signedIn) {
      // The idea waits through sign-in and is sent the moment the session exists.
      try { sessionStorage.setItem(PENDING_PROMPT_KEY, prompt); } catch { /* the URL carries it too */ }
      router.push(`/login?next=${encodeURIComponent(`/?prompt=${encodeURIComponent(prompt)}`)}`);
      return;
    }
    started.current = true;
    setLaunching(prompt); // the message and the working crew are on screen before the network answers
    try { sessionStorage.removeItem(PENDING_PROMPT_KEY); } catch { /* optional */ }
    try {
      const res = await fetch("/api/trips", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ prompt }) });
      if (res.status === 401) { router.push(`/login?next=${encodeURIComponent(`/?prompt=${encodeURIComponent(prompt)}`)}`); return; }
      const body = (await res.json().catch(() => null)) as { tripId?: string; error?: string } | null;
      if (!res.ok || !body?.tripId) throw new Error(readRefusal(res.status, body, res.headers.get("retry-after"), "The trip could not be started. Try again.").message);
      try { sessionStorage.setItem(`trip:${body.tripId}:prompt`, prompt); } catch { /* optional */ }
      router.push(`/trips/${body.tripId}`);
    } catch (err) {
      started.current = false;
      setLaunching(null);
      setText(prompt);
      toast.error(err instanceof Error ? err.message : "The trip could not be started. Try again.");
    }
  }, [router, signedIn, toast]);

  // Arriving from sign-in with a waiting prompt: send it straight away.
  useEffect(() => {
    if (!signedIn) return;
    let waiting = initialPrompt;
    if (!waiting) { try { waiting = sessionStorage.getItem(PENDING_PROMPT_KEY); } catch { waiting = null; } }
    if (waiting) { window.history.replaceState(null, "", "/"); void start(waiting); }
  }, [signedIn, initialPrompt, start]);

  if (launching) return <StudioShell prompt={launching} note="Reading your idea" />;

  const recent = trips.kind === "ready" ? trips.trips.slice(0, 3) : [];
  const extras = trips.kind === "ready" ? trips.extras : {};
  const pick = (prompt: string) => {
    setText(prompt);
    const el = input.current;
    if (!el) return;
    el.focus();
    // After React has written the value: size the box to the example and leave the caret at its end.
    requestAnimationFrame(() => { el.style.height = "auto"; el.style.height = `${Math.min(el.scrollHeight, 180)}px`; el.setSelectionRange(prompt.length, prompt.length); });
  };

  return (
    <div className="relative min-h-dvh overflow-hidden">
      <AppHeader signedIn={signedIn} overlay />
      {/* the sun and its horizon: the one flourish on the page */}
      <div aria-hidden className="pointer-events-none absolute -right-[16vw] -top-[27vw] size-[52vw] max-h-[820px] desk:size-[62vw] max-w-[820px] rounded-full bg-accent opacity-[0.92] desk:-right-[8vw] desk:-top-[18vw]" />
      <svg aria-hidden className="pointer-events-none absolute inset-x-0 top-[min(44vw,560px)] h-40 w-full text-ink opacity-[0.09]" preserveAspectRatio="none" viewBox="0 0 1200 160">
        {[0, 1, 2, 3, 4].map((i) => <path key={i} d={`M0 ${20 + i * 26} C 200 ${-10 + i * 30}, 420 ${70 + i * 22}, 640 ${30 + i * 26} S 1040 ${0 + i * 30}, 1200 ${40 + i * 24}`} fill="none" stroke="currentColor" strokeWidth="1.5" />)}
      </svg>

      <main className="relative mx-auto flex min-h-dvh w-full max-w-[1080px] flex-col px-4 pb-12 pt-[104px] desk:px-8 desk:pt-[17vh]">
        <p className="eyebrow mb-4">One sentence in · a bookable trip out</p>
        <h1 className="font-display text-[84px] leading-[0.86] tracking-[-0.03em] desk:text-[176px]">Where <span className="italic">to?</span></h1>

        <form className="mt-8 max-w-[820px] desk:mt-10" onSubmit={(e) => { e.preventDefault(); void start(text); }} data-testid="prompt-form" data-hydrated={hydrated}>
          <div className="flex items-end gap-2 rounded-[30px] border border-line-strong bg-surface p-2 pl-5 shadow-pop focus-within:border-ink has-[textarea:focus-visible]:outline-2 has-[textarea:focus-visible]:outline-offset-2 has-[textarea:focus-visible]:outline-accent desk:pl-7">
            <textarea
              ref={input} value={text} rows={1} autoFocus onFocus={warm}
              onChange={(e) => { setText(e.target.value); e.target.style.height = "auto"; e.target.style.height = `${Math.min(e.target.scrollHeight, 180)}px`; }}
              onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void start(text); } }}
              placeholder={PLACEHOLDERS[ph]} aria-label="Describe the trip you have in mind" enterKeyHint="go"
              className="max-h-[180px] min-h-[48px] min-w-0 flex-1 resize-none bg-transparent py-3 text-[19px] leading-snug outline-none placeholder:overflow-hidden placeholder:text-ellipsis placeholder:whitespace-nowrap desk:text-[22px]"
              data-testid="prompt-input"
            />
            <button type="submit" disabled={!text.trim()} aria-label="Start planning" className="grid size-12 shrink-0 place-items-center rounded-full bg-accent text-accent-ink transition-[transform,opacity] duration-100 hover:bg-accent-deep active:scale-90 disabled:opacity-30 desk:size-14" data-testid="prompt-submit">
              <ArrowUp size={22} strokeWidth={2.6} />
            </button>
          </div>
        </form>

        <ul className="mt-4 grid max-w-[820px] grid-cols-1 gap-2 min-[520px]:grid-cols-2" aria-label="Example ideas" data-testid="examples">
          {EXAMPLES.map(({ kind, icon: Icon, prompt }) => (
            <li key={kind} className="min-w-0">
              <button
                type="button" onClick={() => pick(prompt)}
                className="group flex min-h-[56px] w-full items-center gap-3 rounded-2xl border border-line-strong bg-surface px-3.5 py-2 text-left transition-[transform,border-color] duration-100 hover:border-ink active:scale-[0.98]"
              >
                <span className="grid size-9 shrink-0 place-items-center rounded-full bg-sunken text-ink-2 transition-colors group-hover:bg-accent-soft group-hover:text-accent-deep" aria-hidden><Icon size={17} /></span>
                <span className="min-w-0 leading-tight">
                  <span className="eyebrow block !text-[9.5px]">{kind}</span>
                  <span className="mt-0.5 block truncate text-[14px] font-medium text-ink">{prompt}</span>
                </span>
              </button>
            </li>
          ))}
        </ul>
        <p className="mt-5 max-w-[620px] text-[14px] leading-relaxed text-ink-2">
          About five minutes, around fifteen taps. A crew of agents researches flights, stays and days while you choose.
        </p>
        <p className="mt-2 flex max-w-[620px] items-start gap-2 text-[14px] leading-relaxed text-ink-2" data-testid="express-explainer">
          <Sparkles size={15} className="mt-[3px] shrink-0 text-accent-deep" aria-hidden />
          <span><b className="font-semibold text-ink">Plan it for me</b> is always one tap away in the Studio: the crew makes every remaining choice, and you approve the finished plan.</span>
        </p>

        {signedIn && recent.length > 0 ? (
          <section className="mt-14 desk:mt-auto desk:pt-16" aria-label="Recent trips" data-testid="recent-trips">
            <div className="mb-3 flex items-end justify-between">
              <h2 className="eyebrow">Pick up where you left off</h2>
              <Link href="/trips" className="tap inline-flex min-h-11 items-center gap-1 text-[13px] font-semibold text-ink-2 hover:text-ink desk:min-h-0">All trips <ArrowRight size={13} aria-hidden /></Link>
            </div>
            <div className="grid gap-4 desk:grid-cols-3">{recent.map((t) => <TripCard key={t.id} trip={t} extra={extras[t.id]} compact />)}</div>
          </section>
        ) : null}
        {signedIn && trips.kind === "ready" && trips.trips.length === 0 ? (
          <p className="mt-10 text-[13.5px] text-ink-2 desk:mt-auto desk:pt-16" data-testid="no-trips-yet">No trips yet. Your first one starts in the box above; one sentence is enough, and it is saved as you go.</p>
        ) : null}
        {!signedIn ? (
          <p className="mt-10 text-[13.5px] text-ink-3 desk:mt-auto desk:pt-16">Type first, sign in after: your idea is kept. <Link href="/login" className="font-semibold text-ink underline decoration-line-strong underline-offset-[3px]">Sign in</Link> to see your trips.</p>
        ) : null}
      </main>
    </div>
  );
}
