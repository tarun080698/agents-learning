"use client";

import type { Card, CardPayload } from "@trip/protocol";
import { AlertTriangle, BookmarkPlus, Check, Info, OctagonAlert, RefreshCcw, ShieldCheck, Sparkles, Undo2 } from "lucide-react";
import { cn } from "@/lib/cn";
import { useCardKeys } from "@/lib/useCardKeys";
import { Sources } from "../ui/Bits";
import { Button } from "../ui/Button";
import { Photo } from "../ui/Photo";
import { useStudio } from "../studio/context";
import { CardShell, Collapsed } from "./Shell";

type Of<T extends CardPayload["type"]> = Extract<CardPayload, { type: T }>;

/* ------------------------------------------------------------------ notice */
const SEVERITY = {
  info: { icon: Info, label: "Good to know", cls: "text-info", tone: "default" as const },
  warning: { icon: AlertTriangle, label: "Heads up", cls: "text-warn", tone: "warn" as const },
  critical: { icon: OctagonAlert, label: "Needs a decision", cls: "text-bad", tone: "bad" as const },
};

/** A plain "Undo" on the card that was answered last; older cards are changed from the board or in words. */
function useUndo(cardId: string): { label: string; onClick: () => void } | null {
  const { act, lastAnsweredId } = useStudio();
  return lastAnsweredId === cardId ? { label: "Undo", onClick: () => void act({ type: "undo" }) } : null;
}

export function NoticeCard({ card, payload, collapsed }: { card: Card; payload: Of<"notice">; collapsed: boolean }) {
  const { act } = useStudio();
  const undo = useUndo(card.id);
  const s = SEVERITY[payload.severity];
  const Icon = s.icon;
  if (collapsed && payload.choices.length > 0) {
    const chosen = payload.choices.find((c) => c.value === payload.choice);
    return <Collapsed label={payload.title} value={chosen?.label ?? "Noted"} action={undo} />;
  }
  return (
    <CardShell tone={s.tone} eyebrow={<><Icon size={13} className={s.cls} aria-hidden /><span className={s.cls}>{s.label}</span></>}>
      <div role={payload.severity === "critical" ? "alert" : undefined}>
        <h3 className="font-display text-[23px] leading-tight">{payload.title}</h3>
        <p className="mt-1.5 text-[14.5px] leading-relaxed text-ink-2">{payload.detail}</p>
        {payload.choices.length > 0 ? (
          <div className="mt-3.5 flex flex-wrap gap-2">
            {payload.choices.map((c, i) => (
              <Button key={c.value} variant={i === 0 ? "solid" : "outline"} disabled={payload.choice != null} onClick={() => void act({ type: "notice_choice", cardId: card.id, choice: c.value })} data-choice={c.value}>
                {payload.choice === c.value ? <Check size={15} aria-hidden /> : null}{c.label}
              </Button>
            ))}
          </div>
        ) : null}
        <Sources sources={payload.sources} className="mt-3.5" />
      </div>
    </CardShell>
  );
}

/* ------------------------------------------------------------------ discovery */
export function DiscoveryCard({ card, payload, collapsed }: { card: Card; payload: Of<"discovery">; collapsed: boolean }) {
  const { act, activeCardId } = useStudio();
  const undo = useUndo(card.id);
  const answer = (accept: boolean) => { if (payload.accepted == null) void act({ type: "discovery", cardId: card.id, accept }); };
  useCardKeys(activeCardId === card.id && payload.accepted == null, { Enter: () => answer(true), y: () => answer(true) });
  if (collapsed) {
    return (
      <Collapsed
        label="Discovery" tone={payload.accepted ? "ok" : "muted"}
        thumb={<Photo src={payload.image} alt="" seed={payload.title} kind="discovery" className="size-8 shrink-0 rounded-full" iconSize={13} />}
        value={payload.title} note={payload.accepted ? "added to your plan" : "skipped"} action={undo}
      />
    );
  }
  return (
    <section className="overflow-hidden rounded-[22px] border border-line bg-surface shadow-card" aria-label={`Discovery: ${payload.title}`}>
      <div className="relative aspect-[16/9] desk:aspect-[21/9]">
        <Photo src={payload.image} alt="" seed={payload.title} kind="discovery" scrim className="absolute inset-0" iconSize={44} />
        <span className="absolute left-3.5 top-3.5 inline-flex items-center gap-1.5 rounded-full bg-black/45 px-2.5 py-1 text-[10.5px] font-bold uppercase tracking-wider text-white backdrop-blur-sm"><Sparkles size={11} aria-hidden />Found for your dates</span>
        <h3 className="absolute inset-x-0 bottom-0 p-4 font-display text-[30px] leading-[1.02] text-white desk:p-5 desk:text-[36px]">{payload.title}</h3>
      </div>
      <div className="p-4 desk:p-5">
        <p className="text-[14.5px] leading-relaxed text-ink-2">{payload.detail}</p>
        <div className="mt-3.5 flex flex-wrap items-center gap-2">
          <Button variant="primary" disabled={payload.accepted != null} onClick={() => answer(true)} data-discovery="add">{payload.accepted ? <Check size={15} aria-hidden /> : null}{payload.addLabel}</Button>
          <Button variant="quiet" disabled={payload.accepted != null} onClick={() => answer(false)} data-discovery="skip">Skip</Button>
          <Sources sources={payload.sources} className="ml-auto" />
        </div>
      </div>
    </section>
  );
}

/* ------------------------------------------------------------------ memory prompt */
export function MemoryPromptCard({ card, payload, collapsed }: { card: Card; payload: Of<"memory_prompt">; collapsed: boolean }) {
  const { act } = useStudio();
  const undo = useUndo(card.id);
  if (collapsed) return <Collapsed label="Memory" tone={payload.choice === "remember" ? "ok" : "muted"} value={payload.choice === "remember" ? "Remembered for next time" : "Kept to this trip"} action={undo} />;
  const answer = (choice: "remember" | "trip_only") => void act({ type: "memory_answer", cardId: card.id, choice });
  return (
    <div className="flex flex-col gap-3 rounded-[20px] border border-dashed border-line-strong bg-surface/70 p-4 desk:flex-row desk:items-center" role="group" aria-label="Memory">
      <span className="grid size-9 shrink-0 place-items-center rounded-full bg-sunken text-ink-2" aria-hidden><BookmarkPlus size={17} /></span>
      <p className="flex-1 text-[14.5px] leading-snug text-ink">{payload.label}</p>
      <div className="flex shrink-0 gap-2">
        <Button size="sm" variant="solid" disabled={payload.choice != null} onClick={() => answer("remember")} data-memory="remember">Remember</Button>
        <Button size="sm" variant="outline" disabled={payload.choice != null} onClick={() => answer("trip_only")} data-memory="trip_only">Just this trip</Button>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ gate */
const IMPACT = [
  { key: "reopens" as const, label: "Reopens", icon: Undo2, cls: "text-warn bg-warn-soft" },
  { key: "rechecks" as const, label: "Re-checks", icon: RefreshCcw, cls: "text-info bg-info-soft" },
  { key: "keeps" as const, label: "Keeps", icon: ShieldCheck, cls: "text-ok bg-ok-soft" },
];

export function GateCard({ card, payload, collapsed }: { card: Card; payload: Of<"gate">; collapsed: boolean }) {
  const { act } = useStudio();
  const undo = useUndo(card.id);
  if (collapsed) return <Collapsed label={payload.title} tone={payload.accepted ? "ok" : "muted"} value={payload.accepted ? payload.confirmLabel : payload.cancelLabel} action={undo} />;
  const answer = (accept: boolean) => void act({ type: "gate", cardId: card.id, accept });
  return (
    <CardShell tone="accent" eyebrow="Before I change anything">
      <div role="alertdialog" aria-live="assertive" aria-label={payload.title}>
        <h3 className="font-display text-[26px] leading-tight">{payload.title}</h3>
        <p className="mt-1.5 text-[14.5px] leading-relaxed text-ink-2">{payload.detail}</p>
        {payload.impact ? (
          <dl className="mt-3.5 grid gap-2 desk:grid-cols-3" data-testid="impact">
            {IMPACT.map(({ key, label, icon: Icon, cls }) => {
              const items = payload.impact?.[key] ?? [];
              return (
                <div key={key} className={cn("rounded-2xl border border-line p-3", items.length === 0 && "opacity-50")}>
                  <dt className="mb-1.5 flex items-center gap-2 text-[12.5px] font-semibold"><span className={cn("grid size-6 place-items-center rounded-full", cls)} aria-hidden><Icon size={12} /></span>{label}</dt>
                  <dd className="text-[13.5px] leading-snug text-ink-2">{items.length > 0 ? <ul className="space-y-0.5">{items.map((i) => <li key={i}>{i}</li>)}</ul> : "Nothing"}</dd>
                </div>
              );
            })}
          </dl>
        ) : null}
        <div className="mt-4 flex flex-wrap gap-2">
          <Button variant="primary" disabled={payload.accepted != null} onClick={() => answer(true)} data-gate="confirm">{payload.confirmLabel}</Button>
          <Button variant="outline" disabled={payload.accepted != null} onClick={() => answer(false)} data-gate="cancel">{payload.cancelLabel}</Button>
        </div>
      </div>
    </CardShell>
  );
}
