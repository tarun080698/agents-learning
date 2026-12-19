import { FLAG_SPECS } from "@trip/engine";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import type { ReactNode } from "react";
import { AgentModels } from "@/components/admin/AgentModels";
import { FeatureFlags } from "@/components/admin/Flags";
import { AppHeader } from "@/components/home/AppHeader";
import { cn } from "@/lib/cn";
import { relativeTime, titleCase } from "@/lib/format";
import { STEP_LABEL, compact, duration, flagValueLabel, ms, pct, usd, type FunnelRow, type TimeToLock } from "@/lib/insights";
import { adminAllowed } from "@/lib/server/admin";
import { loadAgentSettings, type AgentSettings } from "@/lib/server/agentSettings";
import { getEngine } from "@/lib/server/engine";
import { loadFlagSettings, type FlagSettings } from "@/lib/server/flags";
import { loadInsights, type Insights } from "@/lib/server/insights";
import { getSessionUser } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Insights" };
export const dynamic = "force-dynamic";

const RANGES: { label: string; days: number | null }[] = [{ label: "24 hours", days: 1 }, { label: "7 days", days: 7 }, { label: "30 days", days: 30 }, { label: "All time", days: null }];
const TARGET_SEC = 300;

function Section({ id, eyebrow, title, note, children }: { id: string; eyebrow: string; title: string; note?: ReactNode; children: ReactNode }) {
  return (
    <section aria-labelledby={`${id}-h`} className="rounded-[22px] border border-line bg-surface p-4 shadow-card desk:p-6" data-testid={`insights-${id}`}>
      <p className="eyebrow mb-1">{eyebrow}</p>
      <h2 id={`${id}-h`} className="display text-[28px]">{title}</h2>
      {note ? <p className="mt-1 max-w-[70ch] text-[13px] leading-relaxed text-ink-3">{note}</p> : null}
      <div className="mt-4">{children}</div>
    </section>
  );
}

function Tile({ label, value, sub, tone }: { label: string; value: string; sub?: ReactNode; tone?: "ok" | "warn" }) {
  return (
    <div className="min-w-0 rounded-2xl border border-line bg-paper/60 p-3.5">
      <div className="eyebrow !text-[9.5px]">{label}</div>
      <div className="mt-1 truncate font-display text-[32px] leading-none tnum">{value}</div>
      {sub ? <div className={cn("mt-1.5 text-[12px] leading-snug", tone === "ok" ? "text-ok" : tone === "warn" ? "text-warn" : "text-ink-3")}>{sub}</div> : null}
    </div>
  );
}

/** One magnitude, one hue: a thin bar with a rounded data end, anchored to the left. */
function Bar({ share, label, className }: { share: number; label: string; className?: string }) {
  const w = Math.max(0, Math.min(1, Number.isFinite(share) ? share : 0));
  return (
    <div className={cn("h-2.5 w-full overflow-hidden rounded-[4px] bg-sunken", className)} role="img" aria-label={label} title={label}>
      <div className="h-full rounded-r-[4px] bg-ink" style={{ width: `${(w * 100).toFixed(1)}%`, minWidth: w > 0 ? 3 : 0 }} />
    </div>
  );
}

const th = "whitespace-nowrap px-2.5 py-2 text-left font-mono text-[10px] font-medium uppercase tracking-[0.1em] text-ink-3";
const thR = cn(th, "text-right");
const td = "px-2.5 py-2 align-middle text-[13.5px]";
const tdR = cn(td, "text-right tnum");

function TableWrap({ children, label }: { children: ReactNode; label: string }) {
  // Wide tables scroll inside their own box; the page itself never scrolls sideways. (Relative, so visually hidden
  // text inside a table is positioned against this box and cannot widen the page.)
  return <div className="relative -mx-1 overflow-x-auto px-1 scroll-thin" role="region" aria-label={label} tabIndex={0}>{children}</div>;
}

function Funnel({ data }: { data: Insights["funnel"] }) {
  return (
    <TableWrap label="Funnel by chapter">
      <table className="w-full min-w-[640px] border-collapse">
        <thead>
          <tr className="border-b border-line">
            <th scope="col" className={th}>Step</th>
            <th scope="col" className={cn(th, "w-[32%]")}>Share of created trips</th>
            <th scope="col" className={thR}>Trips</th>
            <th scope="col" className={thR}>From previous</th>
            <th scope="col" className={thR}>Real</th>
            <th scope="col" className={thR}>Mock</th>
            <th scope="col" className={thR}>Median step time · real</th>
            <th scope="col" className={thR}>· mock</th>
          </tr>
        </thead>
        <tbody>
          {data.all.map((row: FunnelRow, i) => {
            const real = data.real[i];
            const mock = data.mock[i];
            return (
              <tr key={row.step} className="border-b border-line last:border-0" data-step={row.step}>
                <th scope="row" className={cn(td, "whitespace-nowrap text-left font-semibold")}>{STEP_LABEL[row.step]}</th>
                <td className={td}>
                  <div className="flex items-center gap-2.5">
                    <Bar share={row.fromStart} label={`${STEP_LABEL[row.step]}: ${row.count} trips, ${pct(row.fromStart)} of created`} />
                    <span className="w-10 shrink-0 text-right text-[12.5px] tnum text-ink-2">{pct(row.fromStart)}</span>
                  </div>
                </td>
                <td className={tdR} data-count>{row.count}</td>
                <td className={cn(tdR, row.fromPrev != null && row.fromPrev < 0.7 ? "font-semibold text-warn" : "text-ink-2")}>{row.fromPrev == null ? "–" : pct(row.fromPrev)}{row.fromPrev != null && row.fromPrev < 0.7 ? <span className="sr-only"> (largest drop-offs are flagged)</span> : null}</td>
                <td className={cn(tdR, "text-ink-2")}>{real?.count ?? 0}</td>
                <td className={cn(tdR, "text-ink-2")}>{mock?.count ?? 0}</td>
                <td className={tdR}>{duration(real?.medianSec ?? null)}</td>
                <td className={cn(tdR, "text-ink-2")}>{duration(mock?.medianSec ?? null)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </TableWrap>
  );
}

/** The funnel's two ends and the time between them, per value of each flag that was varied among these trips. */
function ByFlag({ data }: { data: Insights["byFlags"] }) {
  return (
    <div className="mt-6" data-testid="insights-by-flag">
      <h3 className="mb-1 text-[14px] font-semibold">By flag <span className="font-normal text-ink-3">· the values each trip was created with</span></h3>
      {data.length === 0 ? <p className="text-[13px] text-ink-3" data-testid="by-flag-empty">Every trip in this range ran with the same flags.</p> : (
        <TableWrap label="Funnel and time to lock by flag value">
          <table className="w-full min-w-[560px] border-collapse">
            <thead>
              <tr className="border-b border-line">
                <th scope="col" className={th}>Flag</th><th scope="col" className={th}>Value</th><th scope="col" className={thR}>Trips</th>
                <th scope="col" className={thR}>Locked</th><th scope="col" className={thR}>Median to lock</th><th scope="col" className={thR}>· real only</th>
              </tr>
            </thead>
            <tbody>
              {data.flatMap((f) => {
                const spec = FLAG_SPECS.find((s) => s.key === f.key);
                return f.groups.map((g, i) => (
                  <tr key={`${f.key}:${String(g.value)}`} className={cn(i === f.groups.length - 1 && "border-b border-line last:border-0")} data-flag={f.key} data-value={String(g.value)}>
                    <th scope="row" className={cn(td, "whitespace-nowrap text-left font-semibold")}>{i === 0 ? (spec?.label ?? f.key) : <span className="sr-only">{spec?.label ?? f.key}</span>}</th>
                    <td className={cn(td, "whitespace-nowrap", g.value === null && "text-ink-3")}>{flagValueLabel(g.value, spec?.kind === "choice" ? spec.options : [])}</td>
                    <td className={tdR}>{g.trips}</td>
                    <td className={tdR}>{pct(g.trips > 0 ? g.locked / g.trips : null)}<span className="text-ink-3"> · {g.locked}</span></td>
                    <td className={tdR}>{duration(g.timeToLock.medianSec)}</td>
                    <td className={cn(tdR, "text-ink-2")}>{duration(g.timeToLockReal.medianSec)}</td>
                  </tr>
                ));
              })}
            </tbody>
          </table>
        </TableWrap>
      )}
    </div>
  );
}

function LockPanel({ t, title }: { t: TimeToLock; title: string }) {
  const max = Math.max(1, ...t.buckets.map((b) => b.count));
  const onTarget = t.medianSec != null && t.medianSec <= TARGET_SEC;
  return (
    <div className="min-w-0 rounded-2xl border border-line bg-paper/60 p-4" data-mode={t.mode}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h3 className="text-[15px] font-semibold">{title}</h3>
        <span className="text-[12.5px] text-ink-3">{t.locked} locked</span>
      </div>
      <div className="mt-2 flex flex-wrap items-baseline gap-x-5 gap-y-1">
        <span className="font-display text-[38px] leading-none tnum">{duration(t.medianSec)}</span>
        <span className="text-[12.5px] text-ink-2">median · p90 {duration(t.p90Sec)}</span>
        {t.medianSec != null ? <span className={cn("text-[12.5px] font-semibold", onTarget ? "text-ok" : "text-warn")}>{onTarget ? "Within" : "Over"} the 5:00 target · {pct(t.withinTarget)} of locks within it</span> : null}
      </div>
      {t.locked === 0 ? <p className="mt-3 text-[13px] text-ink-3">No locked trips in this range yet.</p> : (
        <ul className="mt-4 space-y-1.5">
          {t.buckets.map((b) => (
            <li key={b.label} className="grid grid-cols-[92px_minmax(0,1fr)_28px] items-center gap-2.5 text-[12.5px]">
              <span className="text-ink-2">{b.label}</span>
              <Bar share={b.count / max} label={`${b.label}: ${b.count} trips`} />
              <span className="text-right tnum text-ink-2">{b.count}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

const REOPEN_LABEL: Record<string, string> = { user: "By the traveler", changed_upstream: "Upstream change", no_longer_holds: "Pick stopped holding" };
const MODE_TONE: Record<string, string> = { real: "bg-info-soft text-info", mock: "bg-warn-soft text-warn", unknown: "bg-sunken text-ink-3" };
const STATUS_TONE: Record<string, string> = { draft: "bg-sunken text-ink-2", planning: "bg-accent-soft text-accent-deep", ready: "bg-ok-soft text-ok", booked: "bg-ok-soft text-ok" };
const pill = "inline-flex items-center whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-bold uppercase tracking-wider";

/** The other admin pages, linked under the title. */
const ADMIN_PAGES = [
  { href: "/admin/growth", label: "Phase exit numbers", testId: "growth-link" },
  { href: "/admin/reports", label: "Reported trips", testId: "reports-link" },
  { href: "/admin/commissions", label: "Import partner commissions", testId: "commissions-link" },
] as const;

export default async function Page({ searchParams }: { searchParams: Promise<{ days?: string }> }) {
  const [sp, user] = await Promise.all([searchParams, getSessionUser()]);
  if (!user) redirect("/login?next=%2Fadmin");
  if (!adminAllowed(user)) notFound();
  const days = sp.days != null && /^\d{1,4}$/.test(sp.days) ? Number(sp.days) : null;

  let data: Insights | null = null;
  try {
    data = await loadInsights(getEngine().db, { days });
  } catch (err) {
    console.error("[admin]", err instanceof Error ? err.message : "insights failed");
  }

  let models: AgentSettings | null = null;
  try {
    models = await loadAgentSettings(getEngine().db);
  } catch (err) {
    console.error("[admin]", err instanceof Error ? err.message : "agent settings failed");
  }

  let flags: FlagSettings | null = null;
  try {
    flags = await loadFlagSettings(getEngine().db);
  } catch (err) {
    console.error("[admin]", err instanceof Error ? err.message : "flags failed");
  }

  return (
    <div className="min-h-dvh">
      <AppHeader signedIn />
      <main className="mx-auto max-w-[1180px] px-4 py-8 desk:px-8 desk:py-12" data-testid="insights">
        <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
          <div>
            <p className="eyebrow mb-2">Insights · read-only</p>
            <h1 className="font-display text-[52px] leading-[0.95] tracking-[-0.02em] desk:text-[72px]">How the journey is <span className="italic">going</span></h1>
            <nav aria-label="More admin pages" className="mt-3 flex flex-wrap gap-2">
              {ADMIN_PAGES.map((a) => (
                <Link key={a.href} href={a.href} className="inline-flex h-11 items-center rounded-full border border-line-strong px-4 text-[13.5px] font-semibold text-ink-2 hover:border-ink hover:text-ink desk:h-9" data-testid={a.testId}>{a.label}</Link>
              ))}
            </nav>
          </div>
          <nav aria-label="Time range" className="flex flex-wrap gap-1 rounded-full border border-line bg-surface p-1">
            {RANGES.map((r) => {
              const on = (r.days ?? null) === (days ?? null);
              return <Link key={r.label} href={r.days ? `/admin?days=${r.days}` : "/admin"} aria-current={on ? "page" : undefined} className={cn("inline-flex h-11 items-center rounded-full px-3.5 text-[13px] font-semibold desk:h-9", on ? "bg-ink text-paper" : "text-ink-2 hover:bg-sunken hover:text-ink")}>{r.label}</Link>;
            })}
          </nav>
        </div>

        {models ? <AgentModels initial={models} /> : null}
        {flags ? <FeatureFlags initial={flags} /> : null}

        {!data ? (
          <p className="rounded-[22px] border border-dashed border-line-strong p-10 text-center text-ink-2" role="alert">The numbers could not be loaded. Check that the database is running, then refresh.</p>
        ) : data.trips.total === 0 ? (
          <div className="rounded-[26px] border border-dashed border-line-strong p-12 text-center">
            <p className="font-display text-[34px]">No trips in this range</p>
            <p className="mx-auto mt-2 max-w-sm text-ink-2">Widen the range, or plan a trip and come back: every step of it will show up here.</p>
            <Link href="/" className="mt-5 inline-flex h-11 items-center rounded-full bg-ink px-5 text-[14.5px] font-semibold text-paper">Plan a trip</Link>
          </div>
        ) : (
          <div className="space-y-5">
            <div className="grid grid-cols-2 gap-3 desk:grid-cols-4" data-testid="insights-tiles">
              <Tile label="Trips started" value={String(data.trips.total)} sub={`${data.trips.real} real · ${data.trips.mock} mock${data.trips.unknown ? ` · ${data.trips.unknown} not started` : ""}`} />
              <Tile label="Locked" value={pct(data.trips.locked / data.trips.total)} sub={`${data.trips.locked} of ${data.trips.total} trips reached lock`} />
              <Tile label="Median time to lock · real" value={duration(data.timeToLock.real.medianSec)} tone={data.timeToLock.real.medianSec == null ? undefined : data.timeToLock.real.medianSec <= TARGET_SEC ? "ok" : "warn"} sub={data.timeToLock.real.medianSec == null ? "No real trip locked yet" : data.timeToLock.real.medianSec <= TARGET_SEC ? "Within the 5:00 target" : "Over the 5:00 target"} />
              <Tile label="Cost per locked trip" value={usd(data.cost.perLockedTripUsd)} sub={`${usd(data.cost.totalUsd)} across ${data.cost.realTrips} real trips`} />
            </div>

            <Section id="funnel" eyebrow="A · Funnel by chapter" title="Where trips get to" note="A trip counts at a step once it has reached it (or any later step). Step time is the median gap between first reaching the previous step and this one, from the event ledger. A conversion under 70% is flagged.">
              <Funnel data={data.funnel} />
              <ByFlag data={data.byFlags} />
            </Section>

            <Section id="lock" eyebrow="B · Time to lock" title="How long a plan takes" note="From trip creation to the first lock. Mock trips run on simulated agents, so their times show UI pacing, not research.">
              <div className="grid gap-3 desk:grid-cols-2">
                <LockPanel t={data.timeToLock.real} title="Real agents" />
                <LockPanel t={data.timeToLock.mock} title="Mock agents" />
              </div>
            </Section>

            <Section id="cost" eyebrow="C · Cost" title="What the research costs" note="Real-agent spend from the cost ledger. Cost per locked trip divides all real spend, abandoned trips included, by the real trips that locked.">
              <div className="mb-4 grid grid-cols-2 gap-3 desk:grid-cols-5">
                <Tile label="Total spend" value={usd(data.cost.totalUsd)} />
                <Tile label="Per locked trip" value={usd(data.cost.perLockedTripUsd)} sub={`${data.cost.lockedRealTrips} locked`} />
                <Tile label="Avg of a locked trip" value={usd(data.cost.avgLockedTripUsd)} />
                <Tile label="Median trip" value={usd(data.cost.medianTripUsd)} />
                <Tile label="Most expensive trip" value={usd(data.cost.maxTripUsd)} />
              </div>
              {data.cost.byAgent.length === 0 ? <p className="text-[13px] text-ink-3">No real-agent calls in this range.</p> : (
                <TableWrap label="Cost per agent">
                  <table className="w-full min-w-[720px] border-collapse">
                    <thead>
                      <tr className="border-b border-line">
                        <th scope="col" className={th}>Agent</th><th scope="col" className={cn(th, "w-[26%]")}>Share of spend</th><th scope="col" className={thR}>USD</th><th scope="col" className={thR}>Calls</th>
                        <th scope="col" className={thR}>USD / call</th><th scope="col" className={thR}>Tokens in</th><th scope="col" className={thR}>Tokens out</th><th scope="col" className={thR}>Cache read</th><th scope="col" className={thR}>Searches</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.cost.byAgent.map((a) => (
                        <tr key={a.agent} className="border-b border-line last:border-0" data-agent={a.agent}>
                          <th scope="row" className={cn(td, "whitespace-nowrap text-left font-semibold")}>{titleCase(a.agent.replace(/_/g, " "))}</th>
                          <td className={td}>
                            <div className="flex items-center gap-2.5">
                              <Bar share={data.cost.totalUsd > 0 ? a.usd / data.cost.totalUsd : 0} label={`${a.agent}: ${usd(a.usd)}, ${pct(data.cost.totalUsd > 0 ? a.usd / data.cost.totalUsd : 0)} of spend`} />
                              <span className="w-10 shrink-0 text-right text-[12.5px] tnum text-ink-2">{pct(data.cost.totalUsd > 0 ? a.usd / data.cost.totalUsd : 0)}</span>
                            </div>
                          </td>
                          <td className={cn(tdR, "font-semibold")}>{usd(a.usd)}</td><td className={tdR}>{a.calls}</td><td className={tdR}>{usd(a.calls > 0 ? a.usd / a.calls : null, 3)}</td>
                          <td className={tdR}>{compact(a.inputTokens)}</td><td className={tdR}>{compact(a.outputTokens)}</td><td className={tdR}>{compact(a.cacheReadTokens)}</td><td className={tdR}>{a.searches}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </TableWrap>
              )}
            </Section>

            <Section id="agents" eyebrow="D · Agents" title="Latency and reliability" note="Task time from started to finished, completed tasks only. Failed is the share of tasks that ended failed. Retries counts retry attempts in the ledger, with the share of tasks that needed more than one. Stalled now is a running task with no heartbeat for over a minute.">
              <TableWrap label="Agent latency and failure rates">
                <table className="w-full min-w-[720px] border-collapse">
                  <thead>
                    <tr className="border-b border-line">
                      <th scope="col" className={th}>Agent</th><th scope="col" className={thR}>Real p50</th><th scope="col" className={thR}>Real p90</th><th scope="col" className={thR}>Runs</th>
                      <th scope="col" className={thR}>Mock p50</th><th scope="col" className={thR}>Mock p90</th><th scope="col" className={thR}>Runs</th>
                      <th scope="col" className={thR}>Failed</th><th scope="col" className={thR}>Retries</th><th scope="col" className={thR}>Revived</th><th scope="col" className={thR}>Cancelled</th><th scope="col" className={thR}>Stalled now</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.agents.map((a) => {
                      const failRate = a.total > 0 ? a.failed / a.total : 0;
                      const retryRate = a.total > 0 ? Math.max(a.retried, a.retryEvents) / a.total : 0;
                      return (
                        <tr key={a.agent} className="border-b border-line last:border-0" data-agent={a.agent}>
                          <th scope="row" className={cn(td, "whitespace-nowrap text-left font-semibold")}>{titleCase(a.agent.replace(/_/g, " "))}</th>
                          <td className={cn(tdR, "font-semibold")}>{ms(a.real.p50)}</td><td className={tdR}>{ms(a.real.p90)}</td><td className={cn(tdR, "text-ink-3")}>{a.real.n}</td>
                          <td className={cn(tdR, "text-ink-2")}>{ms(a.mock.p50)}</td><td className={cn(tdR, "text-ink-2")}>{ms(a.mock.p90)}</td><td className={cn(tdR, "text-ink-3")}>{a.mock.n}</td>
                          <td className={cn(tdR, failRate > 0 && "font-semibold text-bad")}>{pct(failRate, 1)}<span className="text-ink-3"> · {a.failed}</span></td>
                          <td className={cn(tdR, retryRate > 0.1 && "font-semibold text-warn")} title={`${a.retryEvents} retry attempts recorded; ${a.retried} tasks needed more than one attempt`} data-retries={a.retryEvents}>{a.retryEvents}<span className="text-ink-3"> · {pct(retryRate, 1)}</span></td>
                          <td className={cn(tdR, "text-ink-2")} title="Tasks brought back into use after being cancelled or finished">{a.revived}</td>
                          <td className={cn(tdR, "text-ink-2")}>{a.cancelled}</td>
                          <td className={cn(tdR, a.stalled > 0 ? "font-semibold text-bad" : "text-ink-3")}>{a.stalled}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </TableWrap>
            </Section>

            <Section id="reliability" eyebrow="D2 · When things go wrong" title="Failures, reopens and notices" note="A failed scout fails its slot, not the trip. Reopened slots are split by why: the traveler asked, an upstream change moved an agreed plan (it comes back for another look), or a pick stopped holding.">
              <div className="grid grid-cols-2 gap-3 desk:grid-cols-4">
                <Tile label="Slots failed" value={String(data.reliability.slotFailures.reduce((a, r) => a + r.count, 0))} sub={data.reliability.slotFailures.length > 0 ? data.reliability.slotFailures.map((r) => `${titleCase(r.slot)} ${r.count}`).join(" · ") : "None in this range"} tone={data.reliability.slotFailures.length > 0 ? "warn" : "ok"} />
                <Tile label="Slots reopened" value={String(data.reliability.reopened.reduce((a, r) => a + r.count, 0))} sub={data.reliability.reopened.length > 0 ? data.reliability.reopened.map((r) => `${REOPEN_LABEL[r.reason] ?? titleCase(r.reason)} ${r.count}`).join(" · ") : "None in this range"} />
                <Tile label="Notices" value={String(data.reliability.notices.created)} sub={`${data.reliability.notices.answered} answered with a choice · ${data.reliability.slotsWaived} slots skipped · ${data.reliability.discoveriesUnplaced} finds that did not fit a day`} />
                <Tile label="Stalled tasks now" value={String(data.reliability.stalledNow)} sub={`${data.reliability.heartbeatTracked} tasks reported a heartbeat`} tone={data.reliability.stalledNow > 0 ? "warn" : "ok"} />
              </div>
            </Section>

            <Section id="engagement" eyebrow="E · Engagement" title="What travelers do" note={`Counts of actions in the ledger across ${data.engagement.tripsWithActions} trips with at least one action.`}>
              <div className="grid grid-cols-2 gap-3 desk:grid-cols-4">
                <Tile label="Duels shown" value={String(data.engagement.duels.shown)} sub={`${data.engagement.duels.answered} answered · ${data.engagement.duels.skipped} skipped · ${pct(data.engagement.duels.shown > 0 ? data.engagement.duels.answered / data.engagement.duels.shown : null)} answer rate`} />
                <Tile label="Delegated decisions" value={pct(data.engagement.decisions.total > 0 ? data.engagement.decisions.delegated / data.engagement.decisions.total : null)} sub={`${data.engagement.decisions.delegated} of ${data.engagement.decisions.total} option decisions · ${data.engagement.delegateActions} “You pick” taps`} />
                <Tile label="Express" value={String(data.engagement.express.uses)} sub={`“Plan it for me” on ${data.engagement.express.trips} ${data.engagement.express.trips === 1 ? "trip" : "trips"}`} />
                <Tile label="Undo" value={String(data.engagement.undo)} sub={`${data.engagement.reopens} reopens · ${data.engagement.rejects} rejects`} />
                <Tile label="Discoveries shown" value={String(data.engagement.discoveries.shown)} sub={`${data.engagement.discoveries.accepted} added · ${data.engagement.discoveries.declined} declined`} />
                <Tile label="Free-text messages" value={String(data.engagement.says)} sub="Typed into the composer" />
                <Tile label="Amends after lock" value={String(data.engagement.amends)} sub="Regret signal" />
              </div>
              <h3 className="mb-2 mt-5 text-[14px] font-semibold">Refines per slot <span className="font-normal text-ink-3">· a loop here is a quality alarm</span></h3>
              {data.engagement.refines.length === 0 ? <p className="text-[13px] text-ink-3">No refines in this range.</p> : (
                <ul className="max-w-[560px] space-y-1.5" data-testid="refines">
                  {data.engagement.refines.map((r) => {
                    const max = Math.max(1, ...data!.engagement.refines.map((x) => x.count));
                    return (
                      <li key={r.slot} className="grid grid-cols-[92px_minmax(0,1fr)_auto] items-center gap-2.5 text-[12.5px]">
                        <span className="font-medium text-ink">{titleCase(r.slot)}</span>
                        <Bar share={r.count / max} label={`${r.slot}: ${r.count} refines on ${r.trips} trips`} />
                        <span className="whitespace-nowrap text-right tnum text-ink-2">{r.count} · {(r.count / Math.max(1, r.trips)).toFixed(1)} per trip</span>
                      </li>
                    );
                  })}
                </ul>
              )}
            </Section>

            <Section id="recent" eyebrow="F · Recent trips" title="The last thirty" note="Studio opens only for the trip's owner; the share page is public once a trip is locked.">
              <TableWrap label="Recent trips">
                <table className="w-full min-w-[820px] border-collapse">
                  <thead>
                    <tr className="border-b border-line">
                      <th scope="col" className={th}>Trip</th><th scope="col" className={th}>Owner</th><th scope="col" className={th}>Mode</th><th scope="col" className={th}>Status</th>
                      <th scope="col" className={thR}>Progress</th><th scope="col" className={thR}>Cost</th><th scope="col" className={thR}>To lock</th><th scope="col" className={thR}>Created</th><th scope="col" className={th}>Open</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.recent.map((t) => (
                      <tr key={t.id} className="border-b border-line last:border-0" data-trip={t.id}>
                        <th scope="row" className={cn(td, "max-w-[240px] truncate text-left font-semibold")} title={t.title}>{t.title}</th>
                        <td className={cn(td, "max-w-[160px] truncate text-ink-2")} title={t.owner}>{t.owner}</td>
                        <td className={td}><span className={cn(pill, MODE_TONE[t.mode])}>{t.mode}</span></td>
                        <td className={td}><span className={cn(pill, STATUS_TONE[t.status] ?? "bg-sunken text-ink-2")}>{t.status}{t.version > 0 ? ` · v${t.version}` : ""}</span></td>
                        <td className={cn(tdR, "text-ink-2")}>{t.decided}/{t.required}</td>
                        <td className={tdR}>{t.mode === "real" ? usd(t.usd) : "–"}</td>
                        <td className={tdR}>{duration(t.lockSec)}</td>
                        <td className={cn(tdR, "whitespace-nowrap text-ink-2")}>{relativeTime(t.createdAt)}</td>
                        <td className={cn(td, "whitespace-nowrap")}>
                          <Link href={`/trips/${t.id}`} className="inline-flex h-11 min-w-11 items-center font-semibold underline decoration-line-strong underline-offset-[3px] hover:text-accent-deep desk:h-8 desk:min-w-0">Studio</Link>
                          {t.shareToken ? <Link href={`/share/${t.shareToken}`} className="ml-3 inline-flex h-11 min-w-11 items-center font-semibold underline decoration-line-strong underline-offset-[3px] hover:text-accent-deep desk:h-8 desk:min-w-0">Share</Link> : null}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TableWrap>
            </Section>

            <p className="pb-4 text-[12px] text-ink-3">Generated {new Date(data.generatedAt).toISOString().replace("T", " ").slice(0, 19)} UTC · the same numbers as JSON at <code className="font-mono">/api/admin/insights</code></p>
          </div>
        )}
      </main>
    </div>
  );
}
