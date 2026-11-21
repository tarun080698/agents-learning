"use client";

import type { Action, Bookable, BookingRecord } from "@trip/protocol";
import { BedDouble, Bus, Car, Check, FileText, Loader, Paperclip, Plane, Ship, Ticket, TrainFront, TriangleAlert, X, type LucideIcon } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { cn } from "@/lib/cn";
import { bookingFacts, bookingRows, type BookableRow } from "@/lib/dossier";
import { bookingLine } from "@/lib/format";
import { Pill } from "../ui/Bits";
import { Button } from "../ui/Button";
import { useToast } from "../ui/Toast";

/** What the upload route accepts (the server checks again; this only saves a round trip). */
const ACCEPT = ".pdf,.png,.jpg,.jpeg,.webp,.gif,.eml,.txt";
const MAX_BYTES = 8 * 1024 * 1024;
const MAX_TEXT = 20_000;

export interface BookingNotice { id: string; title: string; detail: string }

/** Sends one confirmation file to the trip's upload route. The reason comes back in words when it is refused. */
export async function uploadConfirmation(url: string, file: File): Promise<{ fileId: string; name: string } | { error: string }> {
  const ext = file.name.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1] ?? "";
  if (!ACCEPT.split(",").includes(`.${ext}`)) return { error: "That file type is not supported. Attach a PDF, an image, an .eml email or a text file." };
  if (file.size > MAX_BYTES) return { error: "That file is too large. The limit is 8 MB." };
  try {
    const form = new FormData();
    form.append("file", file, file.name);
    const res = await fetch(url, { method: "POST", credentials: "same-origin", body: form });
    const body = (await res.json().catch(() => null)) as { fileId?: unknown; name?: unknown; error?: unknown } | null;
    if (res.ok && body && typeof body.fileId === "string") return { fileId: body.fileId, name: typeof body.name === "string" ? body.name : file.name };
    return { error: body && typeof body.error === "string" && body.error ? body.error : "The file could not be uploaded. Try again, or paste the text." };
  } catch {
    return { error: "The file could not be uploaded. Try again, or paste the text." };
  }
}

const KIND_ICON = { flight: Plane, stay: BedDouble, activity: Ticket } as const;
/** The journey's row is of kind "flight" whatever the way; its label says which ("Train tickets", "The drive"). */
function rowIcon(b: Pick<Bookable, "kind" | "label">): LucideIcon {
  if (b.kind !== "flight") return KIND_ICON[b.kind];
  return /train/i.test(b.label) ? TrainFront : /coach|bus/i.test(b.label) ? Bus : /ferry/i.test(b.label) ? Ship : /drive/i.test(b.label) ? Car : Plane;
}
const FIELD = "w-full min-w-0 rounded-xl border border-line-strong bg-surface px-3.5 text-[14.5px] text-ink outline-offset-2 placeholder:text-ink-3 focus:border-ink";
const rowKey = (b: { slotId: string; itemId?: string | null }): string => `${b.slotId}|${b.itemId ?? ""}`;

type Hint = { slotId: string; itemId: string | null } | null;

function AttachForm({ hint, what, act, uploadUrl, demo, onSent, onCancel }: {
  hint: Hint; what: string; act: (action: Action) => Promise<boolean>; uploadUrl: string; demo: boolean; onSent: () => void; onCancel: () => void;
}) {
  const toast = useToast();
  const id = useId();
  const [text, setText] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [sending, setSending] = useState(false);
  const pasted = text.trim();

  const submit = async () => {
    if (sending || (!pasted && !file)) return;
    setSending(true);
    let stored: { fileId: string; name: string } | null = null;
    if (file) {
      const up = await uploadConfirmation(uploadUrl, file);
      if ("error" in up) { toast.error(up.error); setSending(false); return; }
      stored = up;
    }
    const ok = await act({
      type: "booking_submit",
      ...(pasted ? { text: pasted.slice(0, MAX_TEXT) } : {}),
      ...(stored ? { fileId: stored.fileId, fileName: stored.name.slice(0, 200) } : {}),
      ...(hint ? { slotId: hint.slotId, ...(hint.itemId ? { itemId: hint.itemId } : {}) } : {}),
    });
    setSending(false);
    if (ok) onSent();
  };

  return (
    <form className="mt-3 rounded-2xl border border-line bg-sunken/50 p-3.5" onSubmit={(e) => { e.preventDefault(); void submit(); }} data-testid="booking-form" aria-label={`Attach a confirmation for ${what}`}>
      <label htmlFor={`${id}-text`} className="text-[13px] font-semibold text-ink">Paste the confirmation text</label>
      <textarea
        id={`${id}-text`} value={text} onChange={(e) => setText(e.target.value)} rows={4} maxLength={MAX_TEXT}
        placeholder="The email or page that confirms the booking: code, dates, names, price"
        className={cn(FIELD, "mt-1.5 block resize-y py-2.5 leading-snug")} data-testid="booking-paste"
      />
      <label htmlFor={`${id}-file`} className="mt-3 block text-[13px] font-semibold text-ink">Or attach the file</label>
      <input
        id={`${id}-file`} type="file" accept={ACCEPT} onChange={(e) => setFile(e.target.files?.[0] ?? null)}
        className="mt-1.5 block min-h-11 w-full min-w-0 text-[13px] text-ink-2 file:mr-3 file:h-10 file:cursor-pointer file:rounded-full file:border file:border-solid file:border-line-strong file:bg-surface file:px-4 file:text-[13px] file:font-semibold file:text-ink"
        data-testid="booking-file"
      />
      <p className="mt-1 text-[12px] text-ink-3">PDF, image, .eml or .txt, up to 8 MB.</p>
      {demo ? <p className="mt-1 text-[12px] text-ink-3" data-testid="booking-demo-note">Demo data: PDFs and images are not read, paste the text instead.</p> : null}
      <div className="mt-3 flex flex-wrap gap-2">
        <Button type="submit" variant="solid" disabled={sending || (!pasted && !file)} aria-busy={sending || undefined} title="Send it to be read" data-testid="booking-submit">{sending ? "Sending" : "Send"}</Button>
        <Button variant="quiet" onClick={onCancel} disabled={sending}>Cancel</Button>
      </div>
    </form>
  );
}

function MarkForm({ target, act, onDone, onCancel }: { target: Bookable; act: (action: Action) => Promise<boolean>; onDone: () => void; onCancel: () => void }) {
  const id = useId();
  const [code, setCode] = useState("");
  const [provider, setProvider] = useState("");
  const [sending, setSending] = useState(false);
  const submit = async () => {
    if (sending) return;
    setSending(true);
    const ok = await act({
      type: "booking_mark", slotId: target.slotId, ...(target.itemId ? { itemId: target.itemId } : {}),
      ...(code.trim() ? { code: code.trim() } : {}), ...(provider.trim() ? { provider: provider.trim() } : {}),
    });
    setSending(false);
    if (ok) onDone();
  };
  return (
    <form className="mt-3 rounded-2xl border border-line bg-sunken/50 p-3.5" onSubmit={(e) => { e.preventDefault(); void submit(); }} data-testid="booking-mark-form" aria-label={`Mark ${target.label} as booked`}>
      <div className="grid gap-3 desk:grid-cols-2">
        <div className="min-w-0">
          <label htmlFor={`${id}-code`} className="text-[13px] font-semibold text-ink">Confirmation code <span className="font-normal text-ink-3">(optional)</span></label>
          <input id={`${id}-code`} type="text" value={code} onChange={(e) => setCode(e.target.value)} maxLength={80} autoComplete="off" className={cn(FIELD, "mt-1.5 h-11")} data-testid="booking-code" />
        </div>
        <div className="min-w-0">
          <label htmlFor={`${id}-provider`} className="text-[13px] font-semibold text-ink">Booked with <span className="font-normal text-ink-3">(optional)</span></label>
          <input id={`${id}-provider`} type="text" value={provider} onChange={(e) => setProvider(e.target.value)} maxLength={120} autoComplete="off" placeholder="Airline, rail or coach company, hotel or booking site" className={cn(FIELD, "mt-1.5 h-11")} data-testid="booking-provider" />
        </div>
      </div>
      <div className="mt-3 flex flex-wrap gap-2">
        <Button type="submit" variant="solid" disabled={sending} data-testid="booking-mark-submit">Mark as booked</Button>
        <Button variant="quiet" onClick={onCancel} disabled={sending}>Cancel</Button>
      </div>
    </form>
  );
}

function Facts({ record }: { record: BookingRecord }) {
  const facts = bookingFacts(record.booking);
  if (facts.length === 0 && !record.fileName) return <p className="text-[13px] text-ink-2">{record.source === "manual" ? "Marked as booked by you." : "No details were read from the confirmation."}</p>;
  return (
    <dl className="grid gap-x-6 gap-y-2 desk:grid-cols-2">
      {facts.map((f) => (
        <div key={f.label} className="min-w-0">
          <dt className="eyebrow !text-[9.5px]">{f.label}</dt>
          <dd className={cn("break-words text-[13.5px] leading-snug text-ink", f.label === "Confirmation" && "font-mono tracking-wide")}>{f.value}</dd>
        </div>
      ))}
      {record.fileName ? (
        <div className="min-w-0">
          <dt className="eyebrow !text-[9.5px]">File</dt>
          <dd className="flex min-w-0 items-center gap-1.5 text-[13.5px] leading-snug text-ink"><FileText size={13} className="shrink-0 text-ink-3" aria-hidden /><span className="truncate">{record.fileName}</span></dd>
        </div>
      ) : null}
    </dl>
  );
}

function Review({ record, canUpdate, act, readOnly }: { record: BookingRecord; canUpdate: boolean; act: (action: Action) => Promise<boolean>; readOnly: boolean }) {
  const [busy, setBusy] = useState(false);
  const resolve = async (choice: "attach" | "update_plan" | "discard") => {
    setBusy(true);
    await act({ type: "booking_resolve", bookingId: record.id, choice });
    setBusy(false);
  };
  return (
    <div className="mt-3 rounded-2xl border border-warn/40 bg-warn-soft p-3.5" data-testid="booking-review" data-booking={record.id}>
      <p className="flex items-center gap-1.5 text-[13px] font-semibold text-warn"><TriangleAlert size={14} className="shrink-0" aria-hidden />This confirmation does not match the plan</p>
      {record.mismatches.length > 0 ? (
        <ul className="mt-1.5 space-y-1 text-[13.5px] leading-snug text-ink">{record.mismatches.map((m) => <li key={m}>{m}</li>)}</ul>
      ) : null}
      <div className="mt-3"><Facts record={record} /></div>
      {!readOnly ? (
        <div className="mt-3.5 flex flex-wrap gap-2">
          <Button size="sm" variant="solid" disabled={busy} onClick={() => void resolve("attach")} data-resolve="attach">Attach anyway</Button>
          {canUpdate ? <Button size="sm" variant="outline" disabled={busy} onClick={() => void resolve("update_plan")} data-resolve="update_plan">Update the plan to match</Button> : null}
          <Button size="sm" variant="quiet" disabled={busy} onClick={() => void resolve("discard")} data-resolve="discard">Discard</Button>
        </div>
      ) : null}
    </div>
  );
}

/**
 * Everything in the plan that can carry a booking, and the confirmations attached to it. The same panel serves the
 * dossier's Booking tab and the Studio's sheet: it only needs the view's booking fields and a way to send actions.
 */
export function BookingPanel({ bookables, bookings, progress, pending, notices = [], demo = false, readOnly = false, act, uploadUrl, className }: {
  bookables: Bookable[]; bookings: BookingRecord[]; progress?: { booked: number; total: number } | null;
  /** A confirmation is being read right now. */
  pending: boolean;
  /** "I couldn't place that confirmation" notices from the feed; one that arrives after a submit is shown here too. */
  notices?: BookingNotice[];
  demo?: boolean; readOnly?: boolean;
  /** Sends an action; resolves false when it was refused (the caller has already said why). */
  act: (action: Action) => Promise<boolean>;
  uploadUrl: string; className?: string;
}) {
  const { required, optional, orphans } = bookingRows(bookables, bookings);
  const [open, setOpen] = useState<{ key: string; mode: "attach" | "mark" } | null>(null);
  const [reading, setReading] = useState(false);
  const [known, setKnown] = useState<string[] | null>(null);
  const sawPending = useRef(false);

  // "Reading" starts with the submit and ends when the engine's reading is over. An answer that was already in
  // the view that came back with the action never shows as pending, so the row also clears by itself.
  useEffect(() => {
    if (!reading) { sawPending.current = false; return; }
    if (pending) { sawPending.current = true; return; }
    if (sawPending.current) { setReading(false); return; }
    const t = setTimeout(() => setReading(false), 2500);
    return () => clearTimeout(t);
  }, [reading, pending]);

  const toggle = (key: string, mode: "attach" | "mark") => setOpen((o) => (o && o.key === key && o.mode === mode ? null : { key, mode }));
  const sent = () => { setOpen(null); setReading(true); setKnown(notices.map((n) => n.id)); };
  const problem = known ? notices.find((n) => !known.includes(n.id)) ?? null : null;
  const line = bookingLine(progress);
  const pct = progress && progress.total > 0 ? Math.min(1, progress.booked / progress.total) : 0;

  const renderRow = ({ bookable: b, attached, review }: BookableRow) => {
    const key = rowKey(b);
    const Icon = rowIcon(b);
    return (
      <li key={key} className="py-4" data-testid="bookable" data-slot={b.slotId} data-item={b.itemId ?? ""} data-booked={b.booked ? "true" : "false"} data-kind={b.kind}>
        <div className="flex items-start gap-3">
          <span className={cn("grid size-9 shrink-0 place-items-center rounded-full", b.booked ? "bg-ok-soft text-ok" : "bg-sunken text-ink-2")} aria-hidden><Icon size={16} /></span>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
              <h4 className="min-w-0 break-words text-[15px] font-semibold text-ink">{b.label}</h4>
              <span data-testid="bookable-status">
                {b.booked ? <Pill tone="ok" className="!py-[3px] !text-[11.5px]"><Check size={11} strokeWidth={3} aria-hidden />Booked</Pill>
                  : review.length > 0 ? <Pill tone="warn" className="!py-[3px] !text-[11.5px]"><TriangleAlert size={11} aria-hidden />Needs a look</Pill>
                  : <Pill className="!py-[3px] !text-[11.5px]">Not booked</Pill>}
              </span>
            </div>
            <p className="mt-0.5 break-words text-[13px] text-ink-2" data-testid="bookable-detail">{b.detail}</p>
          </div>
        </div>
        {attached ? (
          <div className="mt-3 rounded-2xl bg-sunken/60 p-3.5" data-testid="booking-details">
            <Facts record={attached} />
            {attached.mismatches.length > 0 ? <p className="mt-2.5 flex items-start gap-1.5 text-[12.5px] leading-snug text-warn"><TriangleAlert size={13} className="mt-px shrink-0" aria-hidden /><span><b className="font-semibold">Differs from the plan.</b> <span className="text-ink-2">{attached.mismatches.join(" ")}</span></span></p> : null}
            {!readOnly ? (
              <button type="button" onClick={() => void act({ type: "booking_remove", bookingId: attached.id })} className="tap mt-2.5 rounded-full text-[12.5px] font-medium text-ink-2 underline decoration-line-strong underline-offset-[3px] hover:text-ink" aria-label={`Remove the booking from ${b.label}`} data-testid="booking-remove">Remove</button>
            ) : null}
          </div>
        ) : null}
        {review.map((r) => <Review key={r.id} record={r} canUpdate={b.kind !== "activity"} act={act} readOnly={readOnly} />)}
        {!b.booked && !readOnly ? (
          <div className="mt-3 flex flex-wrap gap-2">
            <Button size="sm" variant={open?.key === key && open.mode === "attach" ? "solid" : "outline"} icon={<Paperclip size={13} />} aria-expanded={open?.key === key && open.mode === "attach"} onClick={() => toggle(key, "attach")} data-testid="booking-attach">Attach confirmation</Button>
            <Button size="sm" variant={open?.key === key && open.mode === "mark" ? "solid" : "outline"} icon={<Check size={13} />} aria-expanded={open?.key === key && open.mode === "mark"} onClick={() => toggle(key, "mark")} data-testid="booking-mark">Mark as booked</Button>
          </div>
        ) : null}
        {open?.key === key && open.mode === "attach" ? <AttachForm hint={{ slotId: b.slotId, itemId: b.itemId ?? null }} what={b.label} act={act} uploadUrl={uploadUrl} demo={demo} onSent={sent} onCancel={() => setOpen(null)} /> : null}
        {open?.key === key && open.mode === "mark" ? <MarkForm target={b} act={act} onDone={() => setOpen(null)} onCancel={() => setOpen(null)} /> : null}
      </li>
    );
  };

  return (
    <section className={cn("min-w-0", className)} aria-label="Bookings" data-testid="booking-panel">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-[150px] flex-1">
          <div className="eyebrow mb-1">Bookings</div>
          <p className="font-display text-[26px] leading-tight tnum" data-testid="booking-progress">{line ?? (bookables.length > 0 ? "Nothing needs booking" : "Nothing to book yet")}</p>
          {line ? (
            <div className="mt-2 h-1.5 max-w-[260px] overflow-hidden rounded-full bg-sunken" role="progressbar" aria-label="Required items booked" aria-valuemin={0} aria-valuemax={progress?.total ?? 0} aria-valuenow={progress?.booked ?? 0}>
              <div className="h-full origin-left rounded-full bg-ok transition-transform duration-500 ease-out" style={{ transform: `scaleX(${pct})` }} />
            </div>
          ) : null}
        </div>
        {!readOnly && bookables.length > 0 ? (
          <Button variant={open?.key === "any" ? "solid" : "outline"} icon={<Paperclip size={14} />} aria-expanded={open?.key === "any"} onClick={() => toggle("any", "attach")} className="max-w-full" data-testid="booking-any">Paste or upload any confirmation</Button>
        ) : null}
      </div>
      {open?.key === "any" ? <AttachForm hint={null} what="this trip" act={act} uploadUrl={uploadUrl} demo={demo} onSent={sent} onCancel={() => setOpen(null)} /> : null}

      {pending || reading ? (
        <p role="status" className="mt-3 flex items-center gap-2 rounded-2xl bg-info-soft px-3.5 py-2.5 text-[13.5px] font-medium text-info" data-testid="booking-pending">
          <Loader size={14} className="shrink-0 animate-spin" aria-hidden />Reading your confirmation
        </p>
      ) : null}
      {problem && !pending && !reading ? (
        <div role="alert" className="mt-3 flex items-start gap-2.5 rounded-2xl border border-warn/40 bg-warn-soft px-3.5 py-2.5 text-[13.5px] leading-snug text-ink" data-testid="booking-problem">
          <TriangleAlert size={15} className="mt-0.5 shrink-0 text-warn" aria-hidden />
          <p className="min-w-0 flex-1"><b className="font-semibold">{problem.title}.</b> {problem.detail}</p>
          <button type="button" onClick={() => setKnown(notices.map((n) => n.id))} aria-label="Dismiss" className="tap grid size-7 shrink-0 place-items-center rounded-full text-ink-2 hover:bg-sunken"><X size={14} aria-hidden /></button>
        </div>
      ) : null}

      {orphans.length > 0 ? (
        <div className="mt-4" data-testid="booking-orphans">
          <div className="eyebrow">No longer in the plan</div>
          {orphans.map((r) => (
            r.status === "needs_review" ? <Review key={r.id} record={r} canUpdate={false} act={act} readOnly={readOnly} /> : (
              <div key={r.id} className="mt-3 rounded-2xl bg-sunken/60 p-3.5">
                <p className="mb-2 text-[14px] font-semibold text-ink">{r.label}</p>
                <Facts record={r} />
                {!readOnly ? <button type="button" onClick={() => void act({ type: "booking_remove", bookingId: r.id })} className="tap mt-2.5 rounded-full text-[12.5px] font-medium text-ink-2 underline decoration-line-strong underline-offset-[3px] hover:text-ink" data-testid="booking-remove">Remove</button> : null}
              </div>
            )
          ))}
        </div>
      ) : null}

      {bookables.length === 0 ? (
        <p className="mt-4 rounded-2xl border border-dashed border-line-strong p-6 text-center text-[14px] text-ink-3">How you get there and where you stay appear here once they are decided.</p>
      ) : (
        <>
          <ul className="mt-2 divide-y divide-line">{required.map(renderRow)}</ul>
          {optional.length > 0 ? (
            <>
              <h4 className="eyebrow mt-3 border-t border-line pt-4">Also worth booking</h4>
              <ul className="divide-y divide-line">{optional.map(renderRow)}</ul>
            </>
          ) : null}
        </>
      )}
    </section>
  );
}
