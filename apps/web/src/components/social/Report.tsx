"use client";

import { Check } from "lucide-react";
import { useEffect, useState } from "react";
import { cn } from "@/lib/cn";
import { reportPost, type ReportReason } from "@/lib/social/api";
import { Button } from "../ui/Button";
import { useToast } from "../ui/Toast";
import { Panel } from "./Panel";

const REASONS: { id: ReportReason; label: string; note: string }[] = [
  { id: "fake", label: "Not a real trip", note: "Made up, or the costs are not what they say" },
  { id: "spam", label: "Spam or advertising", note: "Selling something, or posted over and over" },
  { id: "unsafe", label: "Unsafe", note: "Advice that could put someone at risk" },
  { id: "offensive", label: "Offensive", note: "Hateful, harassing or explicit" },
  { id: "other", label: "Something else", note: "Tell us below" },
];

/** A quiet way to flag a trip. Reports go to a person, not an algorithm, and the author is not told who sent them. */
export function ReportSheet({ open, onClose, postId }: { open: boolean; onClose: () => void; postId: string }) {
  const toast = useToast();
  const [reason, setReason] = useState<ReportReason | null>(null);
  const [detail, setDetail] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { if (open) { setReason(null); setDetail(""); setError(null); } }, [open]);

  const send = async () => {
    if (!reason) return;
    setBusy(true);
    const res = await reportPost(postId, reason, detail);
    setBusy(false);
    if (!res.ok) { setError(res.status === 401 ? "Sign in to report a trip." : res.error); return; }
    toast.ok("Thanks. Someone will look at it.");
    onClose();
  };

  return (
    <Panel
      open={open} onClose={onClose} title="Report this trip" eyebrow="Private" testId="report-sheet"
      footer={
        <div>
          {error ? <p className="mb-2 text-[13px] font-medium text-bad" role="alert">{error}</p> : null}
          <Button variant="solid" size="lg" className="w-full" disabled={!reason || busy || (reason === "other" && !detail.trim())} onClick={() => void send()}>{busy ? "Sending…" : "Send report"}</Button>
        </div>
      }
    >
      <p className="mb-3 text-[13.5px] leading-snug text-ink-2">A person reviews every report. The traveler is not told who sent it.</p>
      <div className="space-y-1.5" role="radiogroup" aria-label="What is wrong">
        {REASONS.map((r) => (
          <button key={r.id} type="button" role="radio" aria-checked={reason === r.id} onClick={() => setReason(r.id)} className={cn("flex w-full items-center gap-3 rounded-2xl border px-3.5 py-2.5 text-left transition-colors", reason === r.id ? "border-ink bg-sunken" : "border-line-strong hover:border-ink")}>
            <span className={cn("grid size-5 shrink-0 place-items-center rounded-full border", reason === r.id ? "border-ink bg-ink text-paper" : "border-line-strong")} aria-hidden>{reason === r.id ? <Check size={12} strokeWidth={3} /> : null}</span>
            <span className="leading-tight"><span className="block text-[14.5px] font-semibold">{r.label}</span><span className="block text-[12.5px] text-ink-3">{r.note}</span></span>
          </button>
        ))}
      </div>
      <label className="mt-3 block">
        <span className="mb-1.5 block text-[13px] font-semibold">Anything else? <span className="font-normal text-ink-3">{reason === "other" ? "Required" : "Optional"}</span></span>
        <textarea value={detail} onChange={(e) => setDetail(e.target.value.slice(0, 500))} rows={3} className="w-full resize-none rounded-2xl border border-line-strong bg-paper/60 px-3.5 py-3 text-[15px] leading-snug outline-none focus:border-ink" />
      </label>
    </Panel>
  );
}
