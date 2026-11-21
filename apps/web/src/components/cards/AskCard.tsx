"use client";

import type { Assumption, Card, CardPayload } from "@trip/protocol";
import { CalendarDays, Pencil, X } from "lucide-react";
import { useState } from "react";
import { originPatch } from "@/lib/airports";
import { DISPLAY_FIELD, displayCurrencyPatch, withDisplayAssumption } from "@/lib/brief";
import { cn } from "@/lib/cn";
import { addDays, dateRange } from "@/lib/format";
import { currencyChoices } from "@/lib/money";
import { Button, Chip } from "../ui/Button";
import { useEscape } from "@/lib/useEscape";
import { DateRange } from "../ui/DateRange";
import { SendButton, useSending } from "../ui/SendButton";
import { AirportSuggestions } from "../studio/AirportField";
import { useStudio } from "../studio/context";
import { CardShell, Collapsed } from "./Shell";

type Ask = Extract<CardPayload, { type: "ask" }>;

/** Reads "2027-02-22..2027-02-26" style answers back as "Feb 22–26"; anything else is shown as typed. */
export function prettyAnswer(q: Ask["questions"][number], value: string): string {
  const range = /^(\d{4}-\d{2}-\d{2})\s*(?:\.\.|\/)\s*(\d{4}-\d{2}-\d{2})$/.exec(value);
  if (range) return dateRange(range[1], range[2]);
  return q.chips.find((c) => c.value === value)?.label ?? value;
}

const SOURCE_NOTE: Record<Assumption["source"], string> = { stated: "you said so", memory: "from your profile", default: "a default", inferred: "my guess" };

interface Preset { label: string; patch: Record<string, unknown> }
function presetsFor(field: string): Preset[] | null {
  switch (field) {
    case "travelers":
      return [
        { label: "Solo", patch: { travelers: { adults: 1, children: 0 } } },
        { label: "Two of us", patch: { travelers: { adults: 2, children: 0 } } },
        { label: "Three", patch: { travelers: { adults: 3, children: 0 } } },
        { label: "Four", patch: { travelers: { adults: 4, children: 0 } } },
        { label: "Family of four", patch: { travelers: { adults: 2, children: 2 } } },
      ];
    case "budget":
      return [
        { label: "Lean budget", patch: { budget: { level: "low" } } },
        { label: "Mid budget", patch: { budget: { level: "mid" } } },
        { label: "Treat myself", patch: { budget: { level: "high" } } },
      ];
    case "pace":
      return [
        { label: "Unhurried", patch: { pace: "relaxed" } },
        { label: "Balanced", patch: { pace: "moderate" } },
        { label: "See everything", patch: { pace: "packed" } },
      ];
    default:
      return null;
  }
}

/** The currency control for the "Prices in EUR" chip: the same list, and the same action, as Trip details. */
function CurrencyEditor({ onDone }: { onDone: () => void }) {
  const { act, view } = useStudio();
  const brief = view.trip.brief;
  const base = brief.budget.currency.toUpperCase();
  const shown = (brief.budget.displayCurrency ?? base).toUpperCase();
  const [code, setCode] = useState(shown);
  const submit = () => {
    if (code === shown) return;
    void act({ type: "edit_brief", patch: displayCurrencyPatch(brief, code), confirmed: false }, { assumption: { field: DISPLAY_FIELD, label: `Prices in ${code}` } });
    onDone();
  };
  return (
    <form className="flex flex-wrap gap-2" onSubmit={(e) => { e.preventDefault(); submit(); }}>
      <select
        value={code} onChange={(e) => setCode(e.target.value)} autoFocus aria-label="Show prices in" data-testid="assumption-currency"
        className="h-11 min-w-0 flex-1 basis-[200px] rounded-full border border-line-strong bg-surface px-3.5 text-[14px] outline-none focus:border-ink desk:h-9"
      >
        {currencyChoices(base, brief.budget.displayCurrency).map((c) => <option key={c.code} value={c.code}>{c.code} · {c.name}{c.code === base ? " (as priced)" : ""}</option>)}
      </select>
      <Button type="submit" size="sm" variant="solid" disabled={code === shown}>Change</Button>
      <p className="w-full text-[12px] leading-snug text-ink-3">Amounts are kept in {base}. This only changes how they are shown, so nothing is redone.</p>
    </form>
  );
}

function AssumptionEditor({ assumption, onDone }: { assumption: Assumption; onDone: () => void }) {
  const { act, view } = useStudio();
  const [text, setText] = useState("");
  const presets = presetsFor(assumption.field);
  const isOrigin = assumption.field === "origin";
  // Both halves of the origin are always sent: a lone airport would keep the old city, a lone city the old airport.
  const setOrigin = (o: { airport: string | null; city: string | null; label: string }) => {
    void act({ type: "edit_brief", patch: { origin: { airport: o.airport, city: o.city } }, confirmed: false }, { assumption: { field: "origin", label: o.label } });
    onDone();
  };

  const submitText = () => {
    const v = text.trim();
    if (!v) return;
    if (isOrigin) {
      const o = originPatch(v);
      if (o) setOrigin(o);
      return;
    } else if (assumption.field === "destination") {
      void act({ type: "edit_brief", patch: { destination: { query: v, country: null, packId: null } }, confirmed: false }, { assumption: { field: assumption.field, label: v } });
    } else if (assumption.field === "nights" && /^\d{1,2}$/.test(v)) {
      void act({ type: "edit_brief", patch: { nights: Number(v) }, confirmed: false }, { assumption: { field: assumption.field, label: `${v} nights` } });
    } else {
      // Anything without a structured field goes to the Concierge in words; it becomes the same kind of action.
      void act({ type: "say", text: `Change "${assumption.label}" to: ${v}` });
    }
    onDone();
  };

  return (
    <div className="mt-2 rounded-2xl border border-line bg-paper/60 p-3 anim-rise" data-testid="assumption-editor">
      <div className="mb-2 flex items-center justify-between gap-2">
        <span className="text-[12.5px] text-ink-2">Change <b className="font-semibold text-ink">{assumption.label}</b> <span className="text-ink-3">({SOURCE_NOTE[assumption.source]})</span></span>
        <button type="button" onClick={onDone} aria-label="Close" className="tap grid size-7 place-items-center rounded-full text-ink-3 hover:bg-sunken hover:text-ink"><X size={14} /></button>
      </div>
      {presets ? (
        <div className="mb-2 flex flex-wrap gap-2">
          {presets.map((p) => (
            <Chip key={p.label} selected={p.label === assumption.label} onClick={() => { void act({ type: "edit_brief", patch: p.patch, confirmed: false }, { assumption: { field: assumption.field, label: p.label } }); onDone(); }}>{p.label}</Chip>
          ))}
        </div>
      ) : null}
      {isOrigin ? (
        <AirportSuggestions
          className="mb-2" query={text} current={{ airport: view.trip.brief.origin?.airport, city: view.trip.brief.origin?.city }} selected={view.trip.brief.origin?.airport}
          onPick={(a) => setOrigin({ airport: a.code, city: a.city, label: `From ${a.code}` })}
        />
      ) : null}
      {assumption.field === "dates" ? (
        <div className="mb-2">
          <DateRange
            nights={view.trip.brief.nights} initial={view.trip.brief.dates.start} confirmLabel="Use these dates"
            onConfirm={(s, e) => { void act({ type: "edit_brief", patch: { dates: { start: s, end: e, hint: null } }, confirmed: false }, { assumption: { field: "dates", label: dateRange(s, e) } }); onDone(); }}
          />
        </div>
      ) : null}
      {assumption.field === DISPLAY_FIELD ? <CurrencyEditor onDone={onDone} /> : (
        <form className="flex items-center gap-1.5" onSubmit={(e) => { e.preventDefault(); submitText(); }}>
          <input
            value={text} onChange={(e) => setText(e.target.value)} autoFocus={!presets && assumption.field !== "dates"}
            aria-label={`New value for ${assumption.label}`}
            placeholder={assumption.field === "origin" ? "Airport code or city, e.g. BOS" : assumption.field === "nights" ? "Number of nights" : assumption.field === "destination" ? "Where to instead?" : "Or say it in your own words"}
            className="h-11 min-w-0 flex-1 rounded-full border border-line-strong bg-surface px-3.5 text-[14px] outline-none focus:border-ink desk:h-9"
          />
          <SendButton disabled={!text.trim()} />
        </form>
      )}
    </div>
  );
}

export function AskCard({ card, payload, collapsed }: { card: Card; payload: Ask; collapsed: boolean }) {
  const { act, view } = useStudio();
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [editing, setEditing] = useState<string | null>(null);
  const [calendarFor, setCalendarFor] = useState<string | null>(null);
  const [texts, setTexts] = useState<Record<string, string>>({});
  const [answering, sendingAnswer] = useSending();
  // Escape closes the calendar first, then the assumption editor.
  useEscape(calendarFor != null || editing != null, () => { if (calendarFor != null) setCalendarFor(null); else setEditing(null); });

  if (collapsed) {
    const value = payload.questions.map((q) => (q.answer ? prettyAnswer(q, q.answer) : null)).filter(Boolean).join(" · ") || "Answered";
    return <Collapsed label={payload.questions.length === 1 ? (payload.questions[0]?.prompt ?? "Answered") : "Your answers"} value={value} action={{ label: "Change", onClick: () => void act({ type: "reopen", slotId: card.slotId ?? "brief" }) }} />;
  }

  const open = payload.questions.filter((q) => q.answer == null);
  const answerWith = (next: Record<string, string>) => {
    setDraft(next);
    if (open.every((q) => next[q.id] != null)) sendingAnswer(act({ type: "answer", cardId: card.id, answers: next }));
  };
  const set = (qid: string, value: string) => answerWith({ ...draft, [qid]: value });
  // The display currency is one of the things assumed, whether or not the engine listed it (see withDisplayAssumption).
  const assumptions = withDisplayAssumption(payload.assumptions, view.trip.brief);
  const editingAssumption = assumptions.find((a) => a.field === editing) ?? null;
  const nights = view.trip.brief.nights;

  return (
    <CardShell eyebrow={assumptions.length > 0 ? "Assumed · tap to change" : (payload.title ?? "Quick question")}>
      {assumptions.length > 0 ? (
        <div className="mb-4">
          <div className="flex flex-wrap gap-2">
            {assumptions.map((a) => (
              <button
                key={a.field} type="button" onClick={() => setEditing(editing === a.field ? null : a.field)}
                aria-expanded={editing === a.field} data-assumption={a.field}
                className={cn(
                  "tap group inline-flex h-9 items-center gap-2 rounded-full border border-dashed px-3.5 text-[13.5px] font-medium transition-[transform,border-color,background-color] duration-100 active:scale-95",
                  editing === a.field ? "border-ink bg-sunken" : "border-line-strong hover:border-ink",
                )}
              >
                {a.label}
                <Pencil size={12} className="text-ink-3 group-hover:text-ink" aria-hidden />
                <span className="sr-only">, {SOURCE_NOTE[a.source]}. Change</span>
              </button>
            ))}
          </div>
          {editingAssumption ? <AssumptionEditor assumption={editingAssumption} onDone={() => setEditing(null)} /> : null}
        </div>
      ) : null}

      <div className="space-y-5">
        {payload.questions.map((q) => {
          const chosen = q.answer ?? draft[q.id] ?? null;
          const showCalendar = q.input === "date_range" && (calendarFor === q.id || q.chips.length === 0);
          return (
            <fieldset key={q.id} data-question={q.id} className="min-w-0">
              <legend className="mb-2.5 font-display text-[24px] leading-tight">{q.prompt}</legend>
              {q.input !== "text" ? (
                <div className="flex flex-wrap gap-2">
                  {q.chips.map((c) => (
                    <Chip key={c.value} selected={chosen === c.value} onClick={() => set(q.id, c.value)} className="h-10 px-4 text-[14.5px]">{c.label}</Chip>
                  ))}
                  {q.input === "date_range" && q.chips.length > 0 ? (
                    <Chip icon={<CalendarDays size={14} />} selected={calendarFor === q.id} onClick={() => setCalendarFor(calendarFor === q.id ? null : q.id)} className="h-10 px-4 text-[14.5px]">Pick dates</Chip>
                  ) : null}
                  {chosen && !q.chips.some((c) => c.value === chosen) ? <span className="inline-flex h-10 items-center rounded-full bg-ink px-4 text-[14.5px] font-medium text-paper">{prettyAnswer(q, chosen)}</span> : null}
                </div>
              ) : (
                <form className="flex flex-wrap gap-2" onSubmit={(e) => { e.preventDefault(); const v = (texts[q.id] ?? "").trim(); if (v) set(q.id, v); }}>
                  {q.id === "origin" ? (
                    <AirportSuggestions className="w-full" query={texts[q.id] ?? ""} current={view.trip.brief.origin} selected={chosen} onPick={(a) => set(q.id, a.code)} />
                  ) : null}
                  <input
                    value={texts[q.id] ?? ""} onChange={(e) => setTexts((t) => ({ ...t, [q.id]: e.target.value }))}
                    aria-label={q.prompt} placeholder={q.id === "origin" ? "Airport code or city" : "Type your answer"}
                    className="h-11 min-w-0 flex-1 rounded-full border border-line-strong bg-paper/60 px-4 outline-none focus:border-ink"
                  />
                  <SendButton disabled={!(texts[q.id] ?? "").trim()} busy={answering} className="desk:size-11" />
                </form>
              )}
              {showCalendar ? (
                <div className="mt-3 anim-rise">
                  <DateRange
                    nights={nights}
                    initial={view.trip.brief.dates.start ?? (q.chips[0] && /^\d{4}-\d{2}$/.test(q.chips[0].value) ? `${q.chips[0].value}-01` : addDays(new Date().toISOString().slice(0, 10), 30))}
                    onConfirm={(s, e) => { setCalendarFor(null); set(q.id, `${s}..${e}`); }}
                  />
                </div>
              ) : null}
            </fieldset>
          );
        })}
      </div>
    </CardShell>
  );
}
