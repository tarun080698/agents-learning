import { CheckCircle2, CircleDashed, Hand } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import type { ReactNode } from "react";
import { AppHeader } from "@/components/home/AppHeader";
import { cn } from "@/lib/cn";
import { pct } from "@/lib/insights";
import { adminAllowed } from "@/lib/server/admin";
import { getEngine } from "@/lib/server/engine";
import { EXIT, loadGrowth, reached, type Growth, type MoneyTotal, type Ratio } from "@/lib/server/growth";
import { getSessionUser } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Phase exit numbers" };
export const dynamic = "force-dynamic";

const PARTNER: Record<string, string> = { getyourguide: "GetYourGuide", viator: "Viator", booking: "Booking.com", airalo: "Airalo", insurance: "Insurance", koolee: "Koolee" };

function moneyText(list: MoneyTotal[]): string {
  if (list.length === 0) return "$0";
  return list.map((m) => new Intl.NumberFormat("en-US", { style: "currency", currency: m.currency, maximumFractionDigits: 2 }).format(m.minor / 100)).join(" + ");
}

function Status({ met }: { met: boolean }) {
  return met ? (
    <span className="inline-flex h-8 items-center gap-1.5 rounded-full bg-ok-soft px-3 text-[13px] font-semibold text-ok"><CheckCircle2 size={15} aria-hidden />Reached</span>
  ) : (
    <span className="inline-flex h-8 items-center gap-1.5 rounded-full bg-sunken px-3 text-[13px] font-semibold text-ink-2"><CircleDashed size={15} aria-hidden />Not yet</span>
  );
}

function Phase({ id, n, title, goal, met, children }: { id: string; n: number; title: string; goal: string; met: boolean; children: ReactNode }) {
  return (
    <section aria-labelledby={`${id}-h`} className="rounded-[22px] border border-line bg-surface p-4 shadow-card desk:p-6" data-testid={`growth-${id}`}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="eyebrow mb-1">Phase {n}</p>
          <h2 id={`${id}-h`} className="display text-[28px]">{title}</h2>
          <p className="mt-1 max-w-[70ch] text-[13px] leading-relaxed text-ink-3">Exit when {goal}</p>
        </div>
        <Status met={met} />
      </div>
      <div className="mt-4">{children}</div>
    </section>
  );
}

/** A measured value against its target: the number, what it is out of, and a bar that fills at the target. */
function Gauge({ label, value, sub, progress = null, target }: { label: string; value: string; sub: ReactNode; progress?: number | null; target?: string }) {
  const w = progress == null || !Number.isFinite(progress) ? 0 : Math.max(0, Math.min(1, progress));
  const done = w >= 1;
  return (
    <div className="min-w-0 rounded-2xl border border-line bg-paper/60 p-3.5">
      <div className="eyebrow !text-[9.5px]">{label}</div>
      <div className="mt-1 flex items-baseline gap-2">
        <span className="truncate font-display text-[32px] leading-none tnum">{value}</span>
        {target ? <span className="font-mono text-[11px] text-ink-3">target {target}</span> : null}
      </div>
      {target ? (
        <div className="mt-2.5 h-2 w-full overflow-hidden rounded-[4px] bg-sunken" role="img" aria-label={`${label}: ${progress == null ? "no data yet" : `${Math.round(w * 100)}% of target`}`}>
          <div className={cn("h-full rounded-r-[4px]", done ? "bg-ok" : "bg-ink")} style={{ width: `${(w * 100).toFixed(1)}%`, minWidth: w > 0 ? 3 : 0 }} />
        </div>
      ) : null}
      <div className="mt-1.5 text-[12px] leading-snug text-ink-3">{sub}</div>
    </div>
  );
}

const of = (r: Ratio, what: string) => (r.den === 0 ? `No ${what} yet` : `${r.num.toLocaleString("en-US")} of ${r.den.toLocaleString("en-US")} ${what}`);
const toward = (r: Ratio, target: number) => (r.rate == null ? null : r.rate / target);

const th = "whitespace-nowrap px-2.5 py-2 text-left font-mono text-[10px] font-medium uppercase tracking-[0.1em] text-ink-3";
const thR = cn(th, "text-right");
const td = "px-2.5 py-2 align-middle text-[13.5px]";
const tdR = cn(td, "text-right tnum");

function Partners({ rows }: { rows: Growth["linking"]["partners"] }) {
  if (rows.length === 0) return <p className="mt-4 rounded-2xl border border-dashed border-line-strong p-5 text-center text-[13.5px] text-ink-2">No partner link has been clicked yet.</p>;
  return (
    <div className="relative mt-4 -mx-1 overflow-x-auto px-1 scroll-thin" role="region" aria-label="Click to booking by partner" tabIndex={0}>
      <table className="w-full min-w-[420px] border-collapse">
        <caption className="sr-only">Clicks on partner links and the bookings partners reported, by partner</caption>
        <thead><tr className="border-b border-line"><th scope="col" className={th}>Partner</th><th scope="col" className={thR}>Clicks</th><th scope="col" className={thR}>Bookings</th><th scope="col" className={thR}>Click to booking</th></tr></thead>
        <tbody>
          {rows.map((p) => (
            <tr key={p.partner} className="border-b border-line last:border-0">
              <th scope="row" className={cn(td, "text-left font-semibold")}>{PARTNER[p.partner] ?? p.partner}</th>
              <td className={tdR}>{p.clicks.toLocaleString("en-US")}</td>
              <td className={tdR}>{p.bookings.toLocaleString("en-US")}</td>
              <td className={tdR}>{pct(p.rate, 1)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Months({ months }: { months: Growth["live"]["months"] }) {
  const top = Math.max(EXIT.bookedTripsPerMonth, ...months.map((m) => m.trips));
  return (
    <ol className="mt-4 grid grid-cols-6 items-end gap-2" aria-label="Trips with a live booking, by month">
      {months.map((m) => {
        const h = Math.round((m.trips / top) * 96);
        const label = new Date(`${m.month}-01T00:00:00Z`).toLocaleString("en-US", { month: "short", timeZone: "UTC" });
        return (
          <li key={m.month} className="flex flex-col items-center gap-1.5">
            <span className="font-mono text-[11px] text-ink-2 tnum">{m.trips}</span>
            <div className="flex h-24 w-full items-end rounded-[6px] bg-sunken">
              <div className={cn("w-full rounded-[6px]", m.trips >= EXIT.bookedTripsPerMonth ? "bg-ok" : "bg-ink")} style={{ height: h, minHeight: m.trips > 0 ? 3 : 0 }} />
            </div>
            <span className="text-[12px] text-ink-3">{label}</span>
            <span className="sr-only">{`${m.trips} trips in ${label}`}</span>
          </li>
        );
      })}
    </ol>
  );
}

type TestState = "pass" | "open" | "hand";

const TEST_STATE: Record<TestState, { label: string; tone: string; Icon: typeof CheckCircle2 }> = {
  pass: { label: "Passing", tone: "bg-ok-soft text-ok", Icon: CheckCircle2 },
  open: { label: "Not yet", tone: "bg-sunken text-ink-2", Icon: CircleDashed },
  hand: { label: "Counted by hand", tone: "bg-sunken text-ink-2", Icon: Hand },
};

interface CheapTest { n: number; title: string; measure: string; now: ReactNode; bar: string; state: TestState }

function cheapTests(g: Growth): CheapTest[] {
  const t = g.tests;
  return [
    { n: 1, title: "Copy on today's trip page", measure: "\u201cCopy this trip\u201d taps per trip-page view", now: <>{pct(t.copyTaps.rate, 1)} <span className="text-ink-3">· {of(t.copyTaps, "views")}</span></>, bar: `${pct(EXIT.copyTapRate)} or more tap Copy`, state: reached(t.copyTaps, EXIT.copyTapRate) ? "pass" : "open" },
    { n: 2, title: "One-tap post after the debrief", measure: "Completed trips that publish", now: <>{pct(g.social.postRate.rate)} <span className="text-ink-3">· {of(g.social.postRate, "trips")}</span></>, bar: `${pct(EXIT.postRate)} or more publish`, state: reached(g.social.postRate, EXIT.postRate) ? "pass" : "open" },
    { n: 3, title: "Concierge bookings", measure: "Friends' locked trips booked by hand through partner links", now: <span className="text-ink-3">Kept outside the app</span>, bar: "6 of 10 book through us", state: "hand" },
    { n: 4, title: "Koolee cross-sell", measure: "New York trips that tap Koolee, and that book it", now: <>{pct(g.checkout.koolee.rate, 1)} tap · {pct(g.checkout.kooleeBooked.rate, 1)} book</>, bar: `${pct(EXIT.kooleeRate)} tap and ${pct(EXIT.kooleeBookRate)} book`, state: reached(g.checkout.koolee, EXIT.kooleeRate) && reached(g.checkout.kooleeBooked, EXIT.kooleeBookRate) ? "pass" : "open" },
    { n: 5, title: "Story cards", measure: "Copies made from story card and route reel links", now: <>{t.storyCopies.toLocaleString("en-US")} {t.storyCopies === 1 ? "copy" : "copies"} <span className="text-ink-3">· from {t.storyShares.toLocaleString("en-US")} {t.storyShares === 1 ? "share" : "shares"}</span></>, bar: `${EXIT.storyShares} shares bring ${Math.ceil(EXIT.storyShares * EXIT.storyCopiesPerShare)} or more copies`, state: t.storyMet ? "pass" : "open" },
  ];
}

function CheapTests({ g }: { g: Growth }) {
  return (
    <section aria-labelledby="tests-h" className="rounded-[22px] border border-line bg-surface p-4 shadow-card desk:p-6" data-testid="growth-tests">
      <p className="eyebrow mb-1">Before the big build</p>
      <h2 id="tests-h" className="display text-[28px]">Five cheap tests</h2>
      <p className="mt-1 max-w-[70ch] text-[13px] leading-relaxed text-ink-3">If tests 1 and 2 both fail twice, drop the feed and keep the planner, the partner links and the Koolee bridge. The pass bars are our own targets, not industry numbers.</p>
      <ol className="mt-4 divide-y divide-line border-y border-line">
        {cheapTests(g).map((t) => {
          const s = TEST_STATE[t.state];
          return (
            <li key={t.n} className="grid gap-x-4 gap-y-1.5 py-3 desk:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)_minmax(0,1fr)_auto] desk:items-center" data-testid={`test-${t.n}`}>
              <div className="min-w-0">
                <p className="text-[14.5px] font-semibold"><span className="mr-1.5 font-mono text-[12px] text-ink-3">{t.n}.</span>{t.title}</p>
                <p className="text-[12.5px] leading-snug text-ink-3">{t.measure}</p>
              </div>
              <p className="text-[13.5px] tnum"><span className="sr-only">Now: </span>{t.now}</p>
              <p className="text-[12.5px] text-ink-2"><span className="font-mono text-[10px] uppercase tracking-[0.1em] text-ink-3">Pass </span>{t.bar}</p>
              <span className={cn("inline-flex h-8 w-fit items-center gap-1.5 rounded-full px-3 text-[13px] font-semibold", s.tone)}><s.Icon size={15} aria-hidden />{s.label}</span>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

export default async function Page() {
  const user = await getSessionUser();
  if (!user) redirect("/login?next=%2Fadmin%2Fgrowth");
  if (!adminAllowed(user)) notFound();

  let g: Growth | null = null;
  try {
    g = await loadGrowth(getEngine().db);
  } catch (err) {
    console.error("[admin/growth]", err instanceof Error ? err.message : "growth failed");
  }

  return (
    <div className="min-h-dvh">
      <AppHeader signedIn />
      <main className="mx-auto max-w-[1180px] px-4 py-8 desk:px-8 desk:py-12" data-testid="growth">
        <div className="mb-6">
          <p className="eyebrow mb-2"><Link href="/admin" className="hover:underline">Insights</Link> · roadmap</p>
          <h1 className="font-display text-[52px] leading-[0.95] tracking-[-0.02em] desk:text-[72px]">Phase exit <span className="italic">numbers</span></h1>
          <p className="mt-3 max-w-[62ch] text-[14.5px] leading-relaxed text-ink-2">Each phase ends with a number. These are read live from the database. Demo posts and demo accounts never count, and test bookings count only where the phase is about testing.</p>
        </div>

        {!g ? (
          <p className="rounded-[22px] border border-dashed border-line-strong p-10 text-center text-ink-2" role="alert">The numbers could not be loaded. Check that the database is running, then refresh.</p>
        ) : (
          <div className="space-y-5">
            <CheapTests g={g} />

            <Phase id="social" n={0} title="Social layer" goal="50 real posts exist, 25% of completed trips post, and 8% of trip-page visitors copy." met={g.social.met}>
              <div className="grid gap-3 desk:grid-cols-3">
                <Gauge label="Real posts" value={g.social.realPosts.toLocaleString("en-US")} target={String(EXIT.realPosts)} progress={g.social.realPosts / EXIT.realPosts} sub="Published, not demo" />
                <Gauge label="Completed trips posted" value={pct(g.social.postRate.rate)} target={pct(EXIT.postRate)} progress={toward(g.social.postRate, EXIT.postRate)} sub={of(g.social.postRate, "completed trips")} />
                <Gauge label="Visitors who copy" value={pct(g.social.copyRate.rate, 1)} target={pct(EXIT.copyRate)} progress={toward(g.social.copyRate, EXIT.copyRate)} sub={<>{g.social.copyRate.num.toLocaleString("en-US")} copies per {g.social.copyRate.den.toLocaleString("en-US")} page views · {g.social.lockedCopies} locked, {g.social.bookedCopies} booked</>} />
              </div>
            </Phase>

            <Phase id="linking" n={1} title="Earn by linking" goal="the first commission dollar arrives and we know the click-to-booking rate for each partner." met={g.linking.met}>
              <div className="grid gap-3 desk:grid-cols-3">
                <Gauge label="Live commission, confirmed" value={moneyText(g.linking.live)} target="1.00 in any currency" progress={g.linking.live.length ? 1 : 0} sub={g.linking.firstLiveAt ? `First on ${new Date(g.linking.firstLiveAt).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}` : "None yet"} />
                <Gauge label="Live commission, pending" value={moneyText(g.linking.pending)} sub="Reported by partners, not confirmed yet" />
                <Gauge label="Test commissions" value={g.linking.testCommissions.toLocaleString("en-US")} sub="Mock and sandbox rows: the plumbing works" />
              </div>
              <Partners rows={g.linking.partners} />
            </Phase>

            <Phase id="checkout" n={2} title="Sandbox checkout and Koolee" goal="a whole trip books end to end in sandbox, and 10% of New York trips tap Koolee." met={g.checkout.met}>
              <div className="grid gap-3 desk:grid-cols-2">
                <Gauge label="Trips booked in sandbox" value={String(g.checkout.sandboxTrips)} target="1" progress={g.checkout.sandboxTrips >= 1 ? 1 : 0} sub="Every item confirmed by the providers' test systems" />
                <Gauge label="Trips booked in mock" value={String(g.checkout.mockTrips)} sub="Our own simulated providers" />
                <Gauge label="New York trips that tap Koolee" value={pct(g.checkout.koolee.rate, 1)} target={pct(EXIT.kooleeRate)} progress={toward(g.checkout.koolee, EXIT.kooleeRate)} sub={of(g.checkout.koolee, "trips from JFK, LGA or EWR")} />
                <Gauge label="New York trips that book Koolee" value={pct(g.checkout.kooleeBooked.rate, 1)} target={pct(EXIT.kooleeBookRate)} progress={toward(g.checkout.kooleeBooked, EXIT.kooleeBookRate)} sub={<>{of(g.checkout.kooleeBooked, "trips")} · the cross-sell test passes at 10% tap and 3% book</>} />
              </div>
            </Phase>

            <Phase id="live" n={3} title="Go live" goal="7 booked trips a month cover servers and AI." met={g.live.met}>
              <div className="grid gap-3 desk:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
                <Gauge label="Booked trips, last 30 days" value={String(g.live.last30)} target={String(EXIT.bookedTripsPerMonth)} progress={g.live.last30 / EXIT.bookedTripsPerMonth} sub="Live orders with every item confirmed" />
                <div className="min-w-0 rounded-2xl border border-line bg-paper/60 p-3.5">
                  <div className="eyebrow !text-[9.5px]">By month</div>
                  <Months months={g.live.months} />
                </div>
              </div>
            </Phase>

            <p className="text-[12.5px] text-ink-3">Read at {new Date(g.generatedAt).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" })}. Page views are page loads, not unique people, so the copy rates are floors. Copy taps are counted on trip pages only, and story copies only when the visitor came through the link the share kit copies.</p>
          </div>
        )}
      </main>
    </div>
  );
}
