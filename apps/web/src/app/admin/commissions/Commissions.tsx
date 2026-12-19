"use client";

import type { ReportPartner } from "@trip/protocol";
import { ArrowLeft, Check, CircleAlert, FileUp, Info, Loader2, ScanSearch, X } from "lucide-react";
import Link from "next/link";
import { useMemo, useRef, useState, type ReactNode } from "react";
import { Pill } from "@/components/ui/Bits";
import { Button } from "@/components/ui/Button";
import { cn } from "@/lib/cn";
import { shortDate } from "@/lib/format";
import { money } from "@/lib/social/commerce";
import {
  MAX_CSV_CHARS, PARTNERS, csvDataRows, filterRows, importCommissions, importKey, partnerName, shapeImport,
  type ImportFilter, type ShapedImport, type ShapedRow, type Tone,
} from "@/lib/social/commerceAccount";

const SHOWN = 100;
const th = "whitespace-nowrap px-2.5 py-2 text-left font-mono text-[10px] font-medium uppercase tracking-[0.1em] text-ink-3";
const thR = cn(th, "text-right");
const td = "px-2.5 py-2 align-top text-[13.5px]";
const tdR = cn(td, "text-right tnum");

const STATUS_TONE: Record<string, Tone> = { pending: "info", confirmed: "ok", reversed: "bad" };
const FILTERS: { id: ImportFilter; label: string; key: "rows" | "new" | "update" | "unchanged" | "skip" }[] = [
  { id: "all", label: "All", key: "rows" }, { id: "new", label: "New", key: "new" }, { id: "update", label: "Will change", key: "update" },
  { id: "unchanged", label: "No change", key: "unchanged" }, { id: "skip", label: "Skipped", key: "skip" },
];

type Checked = { key: string; shaped: ShapedImport };

function Step({ n, title, children, aside }: { n: number; title: string; children: ReactNode; aside?: ReactNode }) {
  return (
    <section className="rounded-[22px] border border-line bg-surface p-4 shadow-card desk:p-6" aria-labelledby={`step-${n}`}>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 id={`step-${n}`} className="flex items-center gap-2.5 font-display text-[26px] leading-none">
          <span className="grid size-7 place-items-center rounded-full bg-ink font-mono text-[12px] text-paper" aria-hidden>{n}</span>{title}
        </h2>
        {aside}
      </div>
      {children}
    </section>
  );
}

function Tile({ label, value, sub, tone }: { label: string; value: string; sub?: string; tone?: "ok" | "warn" | "bad" }) {
  return (
    <div className="min-w-0 rounded-2xl border border-line bg-paper/60 p-3.5">
      <div className="eyebrow !text-[9.5px]">{label}</div>
      <div className={cn("mt-1 truncate font-display text-[32px] leading-none tnum", tone === "bad" && "text-bad", tone === "warn" && "text-warn")}>{value}</div>
      {sub ? <div className="mt-1.5 text-[12px] leading-snug text-ink-3">{sub}</div> : null}
    </div>
  );
}

/**
 * Admin: import a partner's commission export. Pick the partner, paste or upload the CSV, check it (a dry run that
 * changes nothing), read what would happen row by row, then apply. Applying the same file twice changes nothing.
 */
export function Commissions() {
  const [partner, setPartner] = useState<ReportPartner>("getyourguide");
  const [csv, setCsv] = useState("");
  const [fileName, setFileName] = useState<string | null>(null);
  const [busy, setBusy] = useState<"check" | "apply" | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [checked, setChecked] = useState<Checked | null>(null);
  const [done, setDone] = useState<ShapedImport | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [filter, setFilter] = useState<ImportFilter>("all");
  const [limit, setLimit] = useState(SHOWN);
  const fileRef = useRef<HTMLInputElement>(null);
  const confirmRef = useRef<HTMLDivElement>(null);
  const resultRef = useRef<HTMLDivElement>(null);

  const key = importKey(partner, csv);
  const stale = checked != null && checked.key !== key;
  const rows = useMemo(() => csvDataRows(csv), [csv]);
  const result = done ?? checked?.shaped ?? null;
  const shown = useMemo(() => (result ? filterRows(result.rows, filter) : []), [result, filter]);

  const reset = () => { setChecked(null); setDone(null); setConfirm(false); setProblem(null); setFilter("all"); setLimit(SHOWN); };
  const edit = (next: string, name: string | null) => { setCsv(next); setFileName(name); setConfirm(false); setDone(null); setProblem(null); };

  const readFile = async (f: File | undefined) => {
    if (!f) return;
    if (f.size > MAX_CSV_CHARS) { setProblem(`That file is ${(f.size / 1_000_000).toFixed(1)} MB. The limit is 2 MB. Split it and import the parts one at a time.`); return; }
    const text = await f.text().catch(() => null);
    if (text == null) { setProblem("That file could not be read."); return; }
    edit(text, f.name);
    if (fileRef.current) fileRef.current.value = "";
  };

  const run = async (apply: boolean) => {
    setBusy(apply ? "apply" : "check"); setProblem(null);
    const r = await importCommissions({ partner, csv, apply });
    setBusy(null);
    if (!r.ok) { setProblem(r.error); if (apply) setConfirm(false); return; }
    const shaped = shapeImport(r.data);
    setFilter("all"); setLimit(SHOWN); setConfirm(false);
    if (apply) setDone(shaped); else { setChecked({ key, shaped }); setDone(null); }
    requestAnimationFrame(() => resultRef.current?.focus());
  };

  const tooBig = csv.length > MAX_CSV_CHARS;
  const canCheck = csv.trim() !== "" && !tooBig && busy == null;
  const canApply = checked != null && !stale && !done && checked.shaped.changes > 0 && busy == null;
  const s = result?.tallies;

  return (
    <main className="mx-auto w-full max-w-[1080px] px-4 pb-28 pt-6 desk:px-8 desk:pb-16 desk:pt-10" data-testid="commissions">
      <Link href="/admin" className="mb-4 inline-flex h-11 items-center gap-1.5 rounded-full text-[13.5px] font-semibold text-ink-2 hover:text-ink desk:h-9"><ArrowLeft size={15} aria-hidden />Admin</Link>
      <p className="eyebrow mb-1.5">Admin · partner reports</p>
      <h1 className="font-display text-[44px] leading-[0.98] tracking-[-0.02em] desk:text-[60px]">Partner commissions</h1>
      <p className="mt-3 max-w-[62ch] text-[15.5px] leading-relaxed text-ink-2">
        Bring in a partner&apos;s commission export. You see what would change, row by row, before anything is recorded. Confirmed rows credit the traveler who made the trip; a cancelled row takes the credit back.
      </p>

      <div className="mt-7 space-y-4">
        <Step n={1} title="Pick the partner">
          <fieldset>
            <legend className="sr-only">Partner</legend>
            <div className="grid gap-2.5 desk:grid-cols-3">
              {PARTNERS.map((p) => {
                const on = partner === p.id;
                return (
                  <label key={p.id} className={cn("relative flex min-h-[72px] cursor-pointer items-start gap-3 rounded-2xl border p-3.5 transition-colors has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-accent", on ? "border-ink bg-paper/70" : "border-line-strong hover:border-ink")}>
                    <input type="radio" name="partner" value={p.id} checked={on} onChange={() => { setPartner(p.id); setConfirm(false); }} className="sr-only" data-testid={`partner-${p.id}`} />
                    <span className={cn("mt-0.5 grid size-5 shrink-0 place-items-center rounded-full border", on ? "border-ink bg-ink text-paper" : "border-line-strong")} aria-hidden>{on ? <Check size={12} /> : null}</span>
                    <span className="min-w-0"><span className="block text-[15px] font-semibold">{p.name}</span><span className="mt-0.5 block text-[13px] leading-snug text-ink-3">{p.hint}</span></span>
                  </label>
                );
              })}
            </div>
          </fieldset>
        </Step>

        <Step n={2} title="Add the file" aside={csv ? <span className="text-[13px] text-ink-3 tnum" data-testid="csv-count">{rows} {rows === 1 ? "row" : "rows"}{fileName ? ` · ${fileName}` : ""}</span> : null}>
          <div className="flex flex-wrap items-center gap-2">
            <input ref={fileRef} type="file" accept=".csv,.tsv,.txt,text/csv,text/plain,text/tab-separated-values" className="sr-only" tabIndex={-1} aria-hidden onChange={(e) => void readFile(e.target.files?.[0])} data-testid="csv-file" />
            <Button variant="outline" className="max-desk:h-11" icon={<FileUp size={15} />} onClick={() => fileRef.current?.click()} disabled={busy != null}>Choose a file</Button>
            <span className="text-[13px] text-ink-3">or paste it below. Comma, semicolon or tab separated, with the header row first. Up to 5,000 rows.</span>
          </div>
          <label htmlFor="csv-text" className="mb-1.5 mt-4 block text-[13px] font-semibold text-ink-2">CSV text</label>
          <textarea
            id="csv-text" value={csv} onChange={(e) => edit(e.target.value, null)} rows={8} spellCheck={false} autoComplete="off" disabled={busy != null}
            placeholder={"Booking ID,Status,Commission,Currency,Campaign\n…"}
            aria-invalid={tooBig || undefined} aria-describedby={tooBig ? "csv-err" : undefined}
            className="w-full resize-y rounded-xl border border-line-strong bg-paper/60 px-3.5 py-3 font-mono text-[13px] leading-relaxed outline-none placeholder:text-ink-3 focus:border-ink disabled:opacity-60 aria-[invalid=true]:border-bad" data-testid="csv-text"
          />
          {tooBig ? <p id="csv-err" className="mt-1.5 text-[13px] font-semibold text-bad" role="alert">That is over 2 MB. Split the file and import the parts one at a time.</p> : null}
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <Button variant="solid" size="lg" className="max-desk:w-full" disabled={!canCheck} onClick={() => void run(false)} aria-busy={busy === "check"} data-testid="csv-check" icon={busy === "check" ? <Loader2 size={16} className="animate-spin motion-reduce:animate-none" /> : <ScanSearch size={16} />}>
              {busy === "check" ? "Checking" : "Check the file"}
            </Button>
            {csv ? <Button variant="quiet" className="max-desk:h-11" disabled={busy != null} onClick={() => { edit("", null); reset(); }} icon={<X size={14} />}>Clear</Button> : null}
            <span className="text-[13px] text-ink-3">This only reads the file. Nothing is recorded yet.</span>
          </div>
          {problem ? (
            <p className="mt-3 flex items-start gap-2 rounded-xl bg-bad-soft px-3.5 py-2.5 text-[13.5px] leading-snug text-bad" role="alert" data-testid="csv-problem"><CircleAlert size={16} className="mt-0.5 shrink-0" aria-hidden />{problem}</p>
          ) : null}
        </Step>

        {result && s ? (
          <div ref={resultRef} tabIndex={-1} className="space-y-4 outline-none" data-testid="csv-result" data-applied={result.applied}>
            <Step n={3} title={result.applied ? "Recorded" : "What would happen"} aside={<Pill tone={result.applied ? "ok" : "info"}>{partnerName(result.partner)} · {result.applied ? "applied" : "dry run"}</Pill>}>
              {result.applied ? (
                <p className="mb-3 flex items-start gap-2 rounded-xl bg-ok-soft px-3.5 py-2.5 text-[14px] leading-snug text-ink" role="status" data-testid="applied-note"><Check size={16} className="mt-0.5 shrink-0 text-ok" aria-hidden />
                  <span><b className="font-semibold">Done.</b> {s.new} new and {s.update} changed {s.new + s.update === 1 ? "row was" : "rows were"} recorded. Importing the same file again changes nothing.</span>
                </p>
              ) : stale ? (
                <p className="mb-3 flex items-start gap-2 rounded-xl bg-warn-soft px-3.5 py-2.5 text-[14px] leading-snug text-ink" role="status" data-testid="stale-note"><Info size={16} className="mt-0.5 shrink-0 text-warn" aria-hidden />The partner or the file changed since this check. Check it again before you apply.</p>
              ) : null}

              <div className="grid grid-cols-2 gap-3 desk:grid-cols-5" data-testid="csv-summary">
                <Tile label="Rows read" value={String(s.rows)} />
                <Tile label={result.applied ? "Created" : "Will create"} value={String(s.new)} />
                <Tile label={result.applied ? "Changed" : "Will change"} value={String(s.update)} />
                <Tile label="No change" value={String(s.unchanged)} />
                <Tile label="Skipped" value={String(s.skip)} tone={s.skip > 0 ? "warn" : undefined} sub={s.skip > 0 ? "See the notes below" : undefined} />
              </div>

              <ul className="mt-4 space-y-1 text-[14px] leading-snug text-ink-2" data-testid="csv-effects">
                <li><b className="font-semibold text-ink tnum">{s.credits}</b> {s.credits === 1 ? "row credits" : "rows credit"} an author. A credit goes out only when the click reference matches a trip with an author.</li>
                <li><b className="font-semibold text-ink tnum">{s.reverses}</b> {s.reverses === 1 ? "row reverses" : "rows reverse"} a credit already given.</li>
                <li>
                  Commission on the {result.changes === 1 ? "row" : "rows"} {result.applied ? "recorded" : "to record"}:{" "}
                  {result.totals.length === 0 ? <b className="font-semibold text-ink">none</b> : result.totals.map((t, i) => <span key={t.currency}>{i > 0 ? " + " : ""}<b className="font-semibold text-ink tnum">{money(t, { exact: true })}</b></span>)}
                </li>
              </ul>

              {result.missing.length > 0 ? (
                <p className="mt-3 flex items-start gap-2 rounded-xl bg-warn-soft px-3.5 py-2.5 text-[13.5px] leading-snug text-ink" role="note"><Info size={15} className="mt-0.5 shrink-0 text-warn" aria-hidden />No column found for {result.missing.join(", ").toLowerCase()}. Check that the partner above is the right one.</p>
              ) : null}

              <details className="mt-4 rounded-2xl border border-line bg-paper/60 px-4 py-3 text-[13.5px]">
                <summary className="cursor-pointer select-none font-semibold marker:text-ink-3">How the columns were read</summary>
                <dl className="mt-2 grid gap-x-6 gap-y-1 desk:grid-cols-2" data-testid="csv-columns">
                  {result.columns.map((c) => (
                    <div key={c.field} className="flex items-baseline justify-between gap-3 border-b border-line py-1.5 last:border-0">
                      <dt className="text-ink-2">{c.label}</dt>
                      <dd className={cn("text-right font-mono text-[12.5px]", c.header == null && "text-ink-3")}>{c.header ?? "not found"}</dd>
                    </div>
                  ))}
                </dl>
              </details>

              <div className="mt-5 flex flex-wrap items-center gap-1.5" role="group" aria-label="Show rows">
                {FILTERS.map((f) => {
                  const n = f.key === "rows" ? s.rows : s[f.key];
                  const on = filter === f.id;
                  return (
                    <button key={f.id} type="button" aria-pressed={on} disabled={n === 0 && f.id !== "all"} onClick={() => { setFilter(f.id); setLimit(SHOWN); }}
                      className={cn("tap inline-flex h-9 items-center gap-1.5 rounded-full border px-3.5 text-[13.5px] font-medium transition-colors disabled:opacity-45", on ? "border-ink bg-ink text-paper" : "border-line-strong bg-surface text-ink hover:border-ink")}>
                      {f.label}<span className={cn("tnum text-[12px]", on ? "opacity-80" : "text-ink-3")}>{n}</span>
                    </button>
                  );
                })}
              </div>

              <RowsTable rows={shown.slice(0, limit)} applied={result.applied} />
              {shown.length > limit ? (
                <div className="mt-3 text-center"><Button variant="outline" className="max-desk:h-11" onClick={() => setLimit((l) => l + 200)}>Show {Math.min(200, shown.length - limit)} more · {shown.length - limit} left</Button></div>
              ) : null}
              {shown.length === 0 ? <p className="mt-3 rounded-2xl border border-dashed border-line-strong px-4 py-6 text-center text-[14px] text-ink-2">No rows in this view.</p> : null}
            </Step>

            {!result.applied ? (
              <Step n={4} title="Apply">
                {result.changes === 0 ? (
                  <p className="text-[14.5px] leading-relaxed text-ink-2" data-testid="nothing-to-apply">Nothing to apply: every valid row is already recorded as it is{s.skip > 0 ? ", and the skipped rows need fixing in the file first" : ""}.</p>
                ) : confirm ? (
                  <div ref={confirmRef} className="rounded-2xl border border-line-strong bg-paper/60 p-4" role="group" aria-labelledby="apply-h" data-testid="apply-confirm">
                    <p id="apply-h" className="text-[15px] font-semibold">Record {result.changes} {result.changes === 1 ? "row" : "rows"} from {partnerName(result.partner)}?</p>
                    <p className="mt-1 max-w-[60ch] text-[13.5px] leading-snug text-ink-2">{s.credits} {s.credits === 1 ? "credit goes" : "credits go"} to authors and {s.reverses} {s.reverses === 1 ? "is" : "are"} taken back. This cannot be undone from here. Importing the same file again changes nothing.</p>
                    <div className="mt-3 flex flex-wrap gap-2">
                      <Button variant="solid" className="max-desk:h-11" autoFocus disabled={busy != null} onClick={() => setConfirm(false)}>Not yet</Button>
                      <Button variant="primary" className="max-desk:h-11" disabled={!canApply} aria-busy={busy === "apply"} onClick={() => void run(true)} data-testid="apply-yes">{busy === "apply" ? <><Loader2 size={15} className="animate-spin motion-reduce:animate-none" aria-hidden />Recording</> : "Yes, record them"}</Button>
                    </div>
                  </div>
                ) : (
                  <div className="flex flex-wrap items-center gap-3">
                    <Button variant="primary" size="lg" className="max-desk:w-full" disabled={!canApply} onClick={() => setConfirm(true)} data-testid="apply">Apply {result.changes} {result.changes === 1 ? "change" : "changes"}</Button>
                    <span className="text-[13px] text-ink-3">{stale ? "Check the file again first." : "You will be asked to confirm."}</span>
                  </div>
                )}
              </Step>
            ) : (
              <div className="mt-4"><Button variant="outline" className="max-desk:h-11" onClick={() => { edit("", null); reset(); window.scrollTo({ top: 0 }); }}>Import another file</Button></div>
            )}
          </div>
        ) : null}
      </div>
    </main>
  );
}

function RowsTable({ rows, applied }: { rows: ShapedRow[]; applied: boolean }) {
  if (rows.length === 0) return null;
  return (
    <div className="relative -mx-1 mt-3 overflow-x-auto px-1 scroll-thin" role="region" aria-label="Rows in the file" tabIndex={0}>
      <table className="w-full min-w-[860px] border-collapse" data-testid="csv-table">
        <caption className="sr-only">{applied ? "What was recorded for each row" : "What applying would do for each row"}</caption>
        <thead>
          <tr className="border-b border-line">
            <th scope="col" className={thR}>Line</th><th scope="col" className={th}>Booking</th><th scope="col" className={th}>Status</th>
            <th scope="col" className={thR}>Commission</th><th scope="col" className={thR}>Booking value</th><th scope="col" className={th}>Booked</th><th scope="col" className={th}>{applied ? "What happened" : "What happens"}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.line} className="border-b border-line last:border-0" data-action={r.action} data-line={r.line}>
              <td className={cn(tdR, "text-ink-3")}>{r.line}</td>
              <th scope="row" className={cn(td, "max-w-[200px] text-left font-mono text-[12.5px] font-medium")}><span className="block truncate" title={r.externalId ?? undefined}>{r.externalId ?? "–"}</span>{r.clickRef ? <span className="block truncate text-[11.5px] font-normal text-ink-3" title={r.clickRef}>click {r.clickRef}</span> : null}</th>
              <td className={td}>{r.status ? <Pill tone={STATUS_TONE[r.status]} className="!py-0.5 text-[11.5px]">{r.status}</Pill> : <span className="text-ink-3">–</span>}{r.existing && r.existing !== r.status ? <span className="mt-1 block text-[11.5px] text-ink-3">was {r.existing}</span> : null}</td>
              <td className={cn(tdR, "font-semibold")}>{r.commission ? money(r.commission, { exact: true }) : "–"}</td>
              <td className={cn(tdR, "text-ink-2")}>{r.booking ? money(r.booking, { exact: true }) : "–"}</td>
              <td className={cn(td, "whitespace-nowrap text-ink-2")}>{r.occurredAt ? shortDate(r.occurredAt) : "–"}</td>
              <td className={cn(td, "min-w-[220px]")}>
                <Pill tone={r.effect.tone}>{r.effect.text}</Pill>
                {r.error ? <span className="mt-1 block text-[12.5px] leading-snug text-bad">{r.error}</span> : null}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
