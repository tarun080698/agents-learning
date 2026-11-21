"use client";

import { Loader } from "lucide-react";
import type { Card, CardPayload } from "@trip/protocol";
import { useState } from "react";
import { useSending } from "../ui/SendButton";
import { Button, Chip } from "../ui/Button";
import { useStudio } from "../studio/context";
import { CardShell, Collapsed } from "./Shell";

type Debrief = Extract<CardPayload, { type: "debrief" }>;
type Pace = NonNullable<Debrief["pace"]>;

const PACES: { value: Pace; label: string }[] = [
  { value: "too_slow", label: "Too slow" },
  { value: "right", label: "About right" },
  { value: "too_packed", label: "Too packed" },
];

function Step({ n, title, hint, children }: { n: number; title: string; hint?: string; children: React.ReactNode }) {
  return (
    <fieldset className="mt-4 min-w-0 border-t border-line pt-3.5">
      <legend className="sr-only">{title}</legend>
      <div className="mb-2.5 flex items-baseline gap-2" aria-hidden>
        <span className="grid size-5 shrink-0 place-items-center self-center rounded-full bg-sunken font-mono text-[10.5px] font-medium text-ink-2">{n}</span>
        <span className="text-[15px] font-semibold text-ink">{title}</span>
        {hint ? <span className="text-[12.5px] text-ink-3">{hint}</span> : null}
      </div>
      {children}
    </fieldset>
  );
}

/** After the trip: three quick questions on one card. Only the pace is needed to send. */
export function DebriefCard({ card, payload, collapsed }: { card: Card; payload: Debrief; collapsed: boolean }) {
  const { act } = useStudio();
  const [best, setBest] = useState<string | null>(null);
  const [issues, setIssues] = useState<string[]>([]);
  const [note, setNote] = useState("");
  const [pace, setPace] = useState<Pace | null>(null);
  const answered = payload.answered;
  const [busy, sending] = useSending();

  if (collapsed) {
    const bestTitle = payload.activities.find((a) => a.id === payload.bestId)?.title ?? null;
    const paceLabel = PACES.find((p) => p.value === payload.pace)?.label ?? "Answered";
    return (
      <div data-testid="debrief">
        <Collapsed label="Debrief" value={`Pace: ${paceLabel.toLowerCase()}`} note={bestTitle ? `best part: ${bestTitle}` : undefined} />
      </div>
    );
  }

  const shownBest = answered ? payload.bestId : best;
  const shownIssues = answered ? payload.issues : issues;
  const shownPace = answered ? payload.pace : pace;
  const toggleIssue = (v: string) => setIssues((list) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]));
  const send = () => {
    if (!pace || answered) return;
    const text = note.trim();
    sending(act({ type: "debrief_answer", cardId: card.id, bestId: best, issues, pace, ...(text ? { note: text } : {}) }));
  };

  return (
    <CardShell tone="accent" eyebrow="After the trip">
      <div data-testid="debrief">
        <h3 className="font-display text-[26px] leading-tight">{payload.title}</h3>
        <p className="mt-1 text-[14px] leading-relaxed text-ink-2">Three quick questions. What you say shapes the next trip, and nothing is remembered without your say.</p>

        {payload.activities.length > 0 ? (
          <Step n={1} title="Best part" hint="Pick one">
            <div className="flex flex-wrap gap-2">
              {payload.activities.map((a) => (
                <Chip key={a.id} selected={shownBest === a.id} disabled={answered} onClick={() => setBest(best === a.id ? null : a.id)} className="max-w-full" data-testid="debrief-best" data-id={a.id}>
                  <span className="truncate">{a.title}</span>
                </Chip>
              ))}
            </div>
          </Step>
        ) : null}

        <Step n={2} title="Anything that did not work" hint="Optional">
          <div className="flex flex-wrap gap-2">
            {payload.issueChips.map((c) => (
              <Chip key={c.value} selected={shownIssues.includes(c.value)} disabled={answered} onClick={() => toggleIssue(c.value)} data-testid="debrief-issue" data-value={c.value}>{c.label}</Chip>
            ))}
          </div>
          <input
            type="text" value={answered ? (payload.note ?? "") : note} onChange={(e) => setNote(e.target.value)} disabled={answered} maxLength={600}
            placeholder="Anything else, in a few words" aria-label="Anything else that did not work"
            className="mt-2.5 h-11 w-full min-w-0 rounded-xl border border-line-strong bg-surface px-3.5 text-[14.5px] outline-offset-2 placeholder:text-ink-3 focus:border-ink disabled:opacity-60" data-testid="debrief-note"
          />
        </Step>

        <Step n={3} title="The pace felt">
          <div className="flex flex-wrap gap-2">
            {PACES.map((p) => (
              <Chip key={p.value} selected={shownPace === p.value} disabled={answered} onClick={() => setPace(p.value)} data-testid="debrief-pace" data-value={p.value}>{p.label}</Chip>
            ))}
          </div>
        </Step>

        <div className="mt-4 flex flex-wrap items-center gap-3">
          <Button variant="primary" disabled={!pace || answered || busy} aria-busy={busy || undefined} icon={busy ? <Loader size={15} className="animate-spin" /> : undefined} onClick={send} data-testid="debrief-send">Send</Button>
          {!pace && !answered ? <span className="text-[12.5px] text-ink-3">Choose a pace to send</span> : null}
        </div>
      </div>
    </CardShell>
  );
}
