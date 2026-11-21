"use client";

import { ArrowRight, ArrowUp } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { AppHeader } from "@/components/home/AppHeader";
import { TripCard } from "@/components/home/TripCard";
import { StudioShell } from "@/components/studio/Studio";
import { useToast } from "@/components/ui/Toast";
import { useHydrated } from "@/lib/useHydrated";
import { useTrips } from "@/lib/useTrips";

const EXAMPLES = [
  "Vietnam, 4 nights and 5 days",
  "A long weekend in Lisbon for two, food first",
  "Ten days in Japan in April, first time",
  "Somewhere warm in February, under $1,500",
  "Oaxaca for Day of the Dead, 5 nights",
  "A slow week in Sicily with my parents",
  "Honeymoon in Bali, two weeks, no rush",
  "Three days in Mexico City, art and tacos",
  "Iceland ring road in 8 days, late June",
];
const PLACEHOLDERS = ["Vietnam, four nights, slow mornings…", "A week in Portugal with good food…", "Somewhere warm in February…", "Tokyo and Kyoto, first time…"];
const VISIBLE = 4;
export const PENDING_PROMPT_KEY = "pendingPrompt";

export function Home({ signedIn, initialPrompt }: { signedIn: boolean; initialPrompt: string | null }) {
  const router = useRouter();
  const toast = useToast();
  const [text, setText] = useState(initialPrompt ?? "");
  const [launching, setLaunching] = useState<string | null>(null);
  const [offset, setOffset] = useState(0);
  const [ph, setPh] = useState(0);
  const input = useRef<HTMLTextAreaElement>(null);
  const started = useRef(false);
  const trips = useTrips(signedIn);
  const hydrated = useHydrated();

  // Anything typed before the page became interactive is kept, not wiped by the first render.
  useEffect(() => {
    const typed = input.current?.value;
    if (typed) setText((t) => t || typed);
  }, []);

  useEffect(() => {
    const a = setInterval(() => setOffset((o) => (o + VISIBLE) % EXAMPLES.length), 5200);
    const b = setInterval(() => setPh((p) => (p + 1) % PLACEHOLDERS.length), 3600);
    return () => { clearInterval(a); clearInterval(b); };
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
      if (!res.ok || !body?.tripId) throw new Error(body?.error ?? "The trip could not be started. Try again.");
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

  const chips = Array.from({ length: VISIBLE }, (_, i) => EXAMPLES[(offset + i) % EXAMPLES.length] as string);
  const recent = trips.kind === "ready" ? trips.trips.slice(0, 3) : [];

  return (
    <div className="relative min-h-dvh overflow-hidden">
      <AppHeader signedIn={signedIn} overlay />
      {/* the sun and its horizon: the one flourish on the page */}
      <div aria-hidden className="pointer-events-none absolute -right-[18vw] -top-[22vw] size-[62vw] max-h-[820px] max-w-[820px] rounded-full bg-accent opacity-[0.92] desk:-right-[8vw] desk:-top-[18vw]" />
      <svg aria-hidden className="pointer-events-none absolute inset-x-0 top-[min(44vw,560px)] h-40 w-full text-ink opacity-[0.09]" preserveAspectRatio="none" viewBox="0 0 1200 160">
        {[0, 1, 2, 3, 4].map((i) => <path key={i} d={`M0 ${20 + i * 26} C 200 ${-10 + i * 30}, 420 ${70 + i * 22}, 640 ${30 + i * 26} S 1040 ${0 + i * 30}, 1200 ${40 + i * 24}`} fill="none" stroke="currentColor" strokeWidth="1.5" />)}
      </svg>

      <main className="relative mx-auto flex min-h-dvh w-full max-w-[1080px] flex-col px-4 pb-12 pt-[104px] desk:px-8 desk:pt-[17vh]">
        <p className="eyebrow mb-4">One sentence in · a bookable trip out</p>
        <h1 className="font-display text-[84px] leading-[0.86] tracking-[-0.03em] desk:text-[176px]">Where <span className="italic">to?</span></h1>

        <form className="mt-8 max-w-[820px] desk:mt-10" onSubmit={(e) => { e.preventDefault(); void start(text); }} data-testid="prompt-form" data-hydrated={hydrated}>
          <div className="flex items-end gap-2 rounded-[30px] border border-line-strong bg-surface p-2 pl-5 shadow-pop focus-within:border-ink desk:pl-7">
            <textarea
              ref={input} value={text} rows={1} autoFocus
              onChange={(e) => { setText(e.target.value); e.target.style.height = "auto"; e.target.style.height = `${Math.min(e.target.scrollHeight, 180)}px`; }}
              onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void start(text); } }}
              placeholder={PLACEHOLDERS[ph]} aria-label="Describe the trip you have in mind" enterKeyHint="go"
              className="max-h-[180px] min-h-[48px] flex-1 resize-none bg-transparent py-3 text-[19px] leading-snug outline-none desk:text-[22px]"
              data-testid="prompt-input"
            />
            <button type="submit" disabled={!text.trim()} aria-label="Start planning" className="grid size-12 shrink-0 place-items-center rounded-full bg-accent text-accent-ink transition-[transform,opacity] duration-100 hover:bg-accent-deep active:scale-90 disabled:opacity-30 desk:size-14" data-testid="prompt-submit">
              <ArrowUp size={22} strokeWidth={2.6} />
            </button>
          </div>
        </form>

        <div className="mt-4 flex max-w-[820px] flex-wrap gap-2" aria-label="Example ideas" data-testid="examples">
          {chips.map((c) => (
            <button
              key={c} type="button" onClick={() => { setText(c); input.current?.focus(); }}
              className="anim-fade inline-flex h-9 items-center rounded-full border border-line-strong bg-surface px-3.5 text-[13.5px] font-medium text-ink-2 transition-[transform,border-color,color] duration-100 hover:border-ink hover:text-ink active:scale-95"
            >
              {c}
            </button>
          ))}
        </div>
        <p className="mt-5 max-w-[560px] text-[14px] leading-relaxed text-ink-3">
          About five minutes, around fifteen taps. A crew of agents researches flights, stays and days while you choose; say “you pick” whenever you would rather not.
        </p>

        {signedIn && recent.length > 0 ? (
          <section className="mt-14 desk:mt-auto desk:pt-16" aria-label="Recent trips" data-testid="recent-trips">
            <div className="mb-3 flex items-end justify-between">
              <h2 className="eyebrow">Pick up where you left off</h2>
              <Link href="/trips" className="inline-flex items-center gap-1 text-[13px] font-semibold text-ink-2 hover:text-ink">All trips <ArrowRight size={13} aria-hidden /></Link>
            </div>
            <div className="grid gap-4 desk:grid-cols-3">{recent.map((t) => <TripCard key={t.id} trip={t} compact />)}</div>
          </section>
        ) : null}
        {!signedIn ? (
          <p className="mt-10 text-[13.5px] text-ink-3 desk:mt-auto desk:pt-16">Type first, sign in after: your idea is kept. <Link href="/login" className="font-semibold text-ink underline decoration-line-strong underline-offset-[3px]">Sign in</Link> to see your trips.</p>
        ) : null}
      </main>
    </div>
  );
}
