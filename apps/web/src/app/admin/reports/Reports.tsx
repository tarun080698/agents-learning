"use client";

import { ArrowLeft, ExternalLink, ShieldOff } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { useToast } from "@/components/ui/Toast";
import { cn } from "@/lib/cn";
import { relativeTime } from "@/lib/format";
import { actOnReport, fetchReports, type ReportRow } from "@/lib/social/api";

const REASON: Record<string, string> = { spam: "Spam", fake: "Not a real trip", unsafe: "Unsafe", offensive: "Offensive", other: "Other" };

function authorOf(a: ReportRow["author"]): { label: string; handle: string | null } {
  if (!a) return { label: "Unknown author", handle: null };
  if (typeof a === "string") return { label: a, handle: null };
  return { label: a.name ?? (a.handle ? `@${a.handle}` : "Unknown author"), handle: a.handle ?? null };
}

function Card({ r, onDone }: { r: ReportRow; onDone: (id: string, action: "dismiss" | "hide") => void }) {
  const toast = useToast();
  const [busy, setBusy] = useState<"dismiss" | "hide" | null>(null);
  const [confirm, setConfirm] = useState(false);
  const root = useRef<HTMLElement>(null);
  const settled = useRef(false);
  // the button that was pressed is replaced by the question: keep the keyboard with it, and send it back on Cancel
  useEffect(() => {
    if (!settled.current) { settled.current = true; return; }
    root.current?.querySelector<HTMLElement>(confirm ? "[data-act=cancel]" : "[data-act=take]")?.focus();
  }, [confirm]);
  const who = authorOf(r.author);
  const reasons = r.reasons && Object.keys(r.reasons).length > 0 ? Object.entries(r.reasons).sort((a, b) => b[1] - a[1]) : [[r.reason, r.count] as [string, number]];
  const act = async (action: "dismiss" | "hide") => {
    setBusy(action);
    const res = await actOnReport(r.id, action);
    setBusy(null);
    if (!res.ok) { toast.error(res.error); return; }
    toast.ok(action === "hide" ? "Taken down. The author still sees it, nobody else does." : "Reports cleared. If the automatic hold took it down, it is back up.");
    onDone(r.id, action);
  };
  return (
    <article ref={root} className="rounded-[22px] border border-line bg-surface p-4 shadow-card desk:p-5" data-testid="report">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="font-display text-[26px] leading-tight">
            {r.shareToken ? <Link href={`/share/${encodeURIComponent(r.shareToken)}`} target="_blank" className="hover:underline">{r.title}<ExternalLink size={14} className="ml-1.5 inline -translate-y-0.5 text-ink-3" aria-label="(opens in a new tab)" /></Link> : r.title}
          </h2>
          <p className="mt-0.5 text-[13.5px] text-ink-2">
            by {who.handle ? <Link href={`/u/${encodeURIComponent(who.handle)}`} target="_blank" className="font-semibold hover:underline">{who.label}</Link> : <span className="font-semibold">{who.label}</span>}
            {who.handle ? <span className="text-ink-3"> @{who.handle}</span> : null}
          </p>
        </div>
        <div className="text-right">
          <p className="font-display text-[34px] leading-none tnum">{r.count}</p>
          <p className="text-[12px] text-ink-3">{r.count === 1 ? "report" : "reports"}</p>
        </div>
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-1.5">
        {reasons.map(([k, n]) => (
          <span key={k} className={cn("inline-flex h-7 items-center gap-1 rounded-full px-2.5 text-[12.5px] font-semibold", k === "unsafe" || k === "offensive" ? "bg-bad-soft text-bad" : "bg-sunken text-ink-2")}>
            {REASON[k] ?? k}{n > 1 ? <span className="tnum">×{n}</span> : null}
          </span>
        ))}
        {r.status === "hidden" ? <span className="inline-flex h-7 items-center gap-1 rounded-full bg-warn-soft px-2.5 text-[12.5px] font-semibold text-warn"><ShieldOff size={13} aria-hidden />Held automatically</span> : null}
        <span className="ml-auto text-[12.5px] text-ink-3">First reported {relativeTime(r.createdAt)}</span>
      </div>

      {r.detail ? <blockquote className="mt-3 border-l-2 border-line-strong pl-3 text-[14px] leading-relaxed text-ink-2">“{r.detail}”</blockquote> : null}

      <div className="mt-4 flex flex-wrap items-center justify-end gap-2 border-t border-line pt-3">
        {confirm ? (
          <>
            <span className="mr-auto text-[13px] text-ink-2">Take it off the timeline and every page but the author&apos;s?</span>
            <Button variant="quiet" size="sm" className="max-desk:h-11" data-act="cancel" onClick={() => setConfirm(false)}>Cancel</Button>
            <Button variant="danger" size="sm" className="max-desk:h-11" disabled={busy != null} onClick={() => void act("hide")}>{busy === "hide" ? "Taking down…" : "Yes, take it down"}</Button>
          </>
        ) : (
          <>
            <Button variant="outline" size="sm" className="max-desk:h-11" disabled={busy != null} onClick={() => void act("dismiss")}>{busy === "dismiss" ? "Clearing…" : "Dismiss reports"}</Button>
            <Button variant="danger" size="sm" className="max-desk:h-11" data-act="take" disabled={busy != null} onClick={() => setConfirm(true)}>Take down</Button>
          </>
        )}
      </div>
    </article>
  );
}

/** Reported trips, most reported first. One decision per post: clear the reports, or take the post down. */
export function Reports({ initial }: { initial: ReportRow[] | null }) {
  const [rows, setRows] = useState<ReportRow[] | null>(initial);
  const [loading, setLoading] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const [error, setError] = useState<string | null>(initial ? null : "Reports did not load. Check that the database is running.");
  const reload = async () => {
    setLoading(true);
    const res = await fetchReports();
    setLoading(false);
    if (!res.ok) { setError(res.error); return; }
    setError(null);
    setRows(res.data.reports);
  };

  return (
    <main className="mx-auto max-w-[820px] px-4 py-8 desk:px-8 desk:py-12" data-testid="reports">
      <Link href="/admin" className="mb-4 inline-flex h-11 items-center gap-1.5 rounded-full text-[13.5px] font-semibold text-ink-2 hover:text-ink desk:h-9"><ArrowLeft size={15} aria-hidden />Insights</Link>
      <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="eyebrow mb-2">Moderation</p>
          <h1 ref={heading} tabIndex={-1} className="font-display text-[48px] leading-[0.95] tracking-[-0.02em] outline-none desk:text-[64px]">Reported <span className="italic">trips</span></h1>
          <p className="mt-2 max-w-[58ch] text-[14px] leading-relaxed text-ink-3">Three reports from accounts older than a week hold a post automatically until someone looks. Dismissing puts a held post back.</p>
        </div>
        <Button variant="outline" size="sm" className="max-desk:h-11" disabled={loading} onClick={() => void reload()}>{loading ? "Refreshing…" : "Refresh"}</Button>
      </div>

      {error ? <p className="mb-4 rounded-[22px] border border-dashed border-line-strong p-6 text-center text-ink-2" role="alert">{error}</p> : null}

      {rows && rows.length === 0 ? (
        <div className="rounded-[26px] border border-dashed border-line-strong p-12 text-center" data-testid="reports-empty">
          <p className="font-display text-[32px]">No open reports</p>
          <p className="mx-auto mt-2 max-w-sm text-ink-2">When someone flags a trip, it shows up here with their reason.</p>
        </div>
      ) : null}

      <ul className="space-y-3">
        <AnimatePresence initial={false}>
          {(rows ?? []).map((r) => (
            <motion.li key={r.id} layout exit={{ opacity: 0, height: 0, marginTop: 0 }} transition={{ duration: 0.2 }}>
              <Card r={r} onDone={(id) => { setRows((p) => (p ?? []).filter((x) => x.id !== id)); /* the card that had focus is gone */ heading.current?.focus(); }} />
            </motion.li>
          ))}
        </AnimatePresence>
      </ul>
    </main>
  );
}
