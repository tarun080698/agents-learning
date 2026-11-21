"use client";

import type { FlagKey, FlagSpec } from "@trip/engine";
import { Minus, Plus, RotateCcw } from "lucide-react";
import { useEffect, useState } from "react";
import { cn } from "@/lib/cn";
import { flagValueLabel, type FlagValue } from "@/lib/insights";
import type { FlagSettings } from "@/lib/server/flags";

const pill = "inline-flex items-center whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-bold uppercase tracking-wider";
const stamp = (iso: string | undefined): string | null => {
  const d = iso ? new Date(iso) : null;
  return d && !Number.isNaN(d.getTime()) ? `${d.toISOString().slice(0, 16).replace("T", " ")} UTC` : null;
};
const optionsOf = (spec: FlagSpec) => (spec.kind === "choice" ? spec.options : []);

/** Flags whose name on this page says more than the engine's own label: what it uses and that it is billed. */
const LABELS: Partial<Record<FlagKey, string>> = {
  "ask.budget": "Ask for the budget (one optional question)",
  "days.measured_travel": "Measured travel times (uses Google Routes, costs money)",
};
const labelOf = (spec: FlagSpec): string => LABELS[spec.key] ?? spec.label;
/** What turning a paid flag on means, for the confirmation: who is billed, and from when. */
const PAID_NOTE: Partial<Record<FlagKey, string>> = {
  "days.measured_travel": "Every day plan composed from now on is billed by Google Routes, on every trip.",
};

function Switch({ on, disabled, labelledBy, onChange }: { on: boolean; disabled: boolean; labelledBy: string; onChange: (next: boolean) => void }) {
  return (
    <button
      type="button" role="switch" aria-checked={on} aria-labelledby={labelledBy} disabled={disabled} onClick={() => onChange(!on)} data-testid="flag-control"
      className="group inline-flex h-11 items-center gap-2.5 rounded-full pl-1 pr-2 text-[13px] font-semibold text-ink disabled:opacity-50 desk:h-9"
    >
      <span className={cn("relative h-7 w-12 shrink-0 rounded-full transition-colors duration-150", on ? "bg-ink" : "bg-line-strong")} aria-hidden>
        <span className={cn("absolute left-0.5 top-0.5 size-6 rounded-full bg-surface shadow-[0_1px_2px_rgb(0_0_0/0.25)] transition-transform duration-150", on && "translate-x-5")} />
      </span>
      <span className="w-6 text-left">{on ? "On" : "Off"}</span>
    </button>
  );
}

function NumberStepper({ value, min, max, label, disabled, labelledBy, onChange }: { value: number; min: number; max: number; label: string; disabled: boolean; labelledBy: string; onChange: (next: number) => void }) {
  const [draft, setDraft] = useState(String(value));
  useEffect(() => setDraft(String(value)), [value]);
  const commit = () => {
    const n = draft.trim() === "" ? Number.NaN : Number(draft);
    const next = Number.isFinite(n) ? Math.max(min, Math.min(max, Math.round(n))) : value;
    setDraft(String(next));
    if (next !== value) onChange(next);
  };
  const btn = "grid size-10 shrink-0 place-items-center rounded-lg text-ink hover:bg-sunken disabled:opacity-35 desk:size-8";
  return (
    <div className="inline-flex items-center gap-0.5 rounded-xl border border-line-strong bg-paper p-0.5">
      <button type="button" className={btn} disabled={disabled || value <= min} onClick={() => onChange(value - 1)} aria-label={`Decrease ${label}`}><Minus size={14} aria-hidden /></button>
      <input
        type="number" inputMode="numeric" min={min} max={max} step={1} value={draft} disabled={disabled} aria-labelledby={labelledBy} data-testid="flag-control"
        onChange={(e) => setDraft(e.target.value)} onBlur={commit} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); commit(); } }}
        className="h-10 w-11 bg-transparent text-center text-[15px] font-semibold tnum outline-offset-2 [appearance:textfield] disabled:opacity-50 desk:h-8 [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
      />
      <button type="button" className={btn} disabled={disabled || value >= max} onClick={() => onChange(value + 1)} aria-label={`Increase ${label}`}><Plus size={14} aria-hidden /></button>
    </div>
  );
}

function Choice({ value, options, disabled, labelledBy, onChange }: { value: string; options: readonly { value: string; label: string }[]; disabled: boolean; labelledBy: string; onChange: (next: string) => void }) {
  return (
    <div role="radiogroup" aria-labelledby={labelledBy} className="grid auto-cols-fr grid-flow-col gap-1 rounded-xl bg-sunken p-1" data-testid="flag-control">
      {options.map((o) => (
        <button
          key={o.value} type="button" role="radio" aria-checked={value === o.value} disabled={disabled} data-value={o.value} onClick={() => { if (value !== o.value) onChange(o.value); }}
          className={cn("h-9 whitespace-nowrap rounded-lg px-3 text-[13px] font-semibold transition-colors duration-100 disabled:opacity-50 desk:h-7", value === o.value ? "bg-surface text-ink shadow-[0_1px_2px_rgb(0_0_0/0.12)]" : "text-ink-2 hover:text-ink")}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** Admin control: experiment flags and kill switches. Saved to the database; the engine picks a change up within seconds. */
export function FeatureFlags({ initial }: { initial: FlagSettings }) {
  const [data, setData] = useState(initial);
  const [busy, setBusy] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [message, setMessage] = useState<{ tone: "ok" | "error"; text: string } | null>(null);

  async function save(spec: FlagSpec, value: FlagValue) {
    setBusy(spec.key);
    setConfirming(null);
    setMessage(null);
    try {
      const res = await fetch("/api/admin/flags", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ key: spec.key, value }) });
      const payload = (await res.json()) as FlagSettings & { error?: string };
      if (!res.ok) throw new Error(payload.error ?? "Could not save.");
      setData(payload);
      const now = flagValueLabel(payload.values[spec.key], optionsOf(spec));
      const when = payload.journey.includes(spec.key) ? "Trips created from now on get it." : "It applies at once.";
      setMessage({ tone: "ok", text: payload.overridden.includes(spec.key) ? `${labelOf(spec)}: ${now}. ${when}` : `${labelOf(spec)} is back to its default (${now}). ${when}` });
    } catch (err) {
      setMessage({ tone: "error", text: err instanceof Error ? err.message : "Could not save." });
    } finally {
      setBusy(null);
    }
  }

  const groups = [...new Set(data.specs.map((s) => s.group))];
  const changed = data.overridden.length;

  return (
    <section aria-labelledby="flags-h" className="mb-5 rounded-[22px] border border-line bg-surface p-4 shadow-card desk:p-6" data-testid="flags">
      <p className="eyebrow mb-1.5">Settings · experiments and switches</p>
      <h2 id="flags-h" className="font-display text-[30px] leading-none">Flags</h2>
      <p className="mt-2 max-w-[70ch] text-[14px] text-ink-2" data-testid="flags-note">
        Flags that shape the journey apply to trips created from now on; a trip keeps the values it started with. Monitor flags apply at once.{" "}
        {changed === 0 ? "Every flag is at its default." : `${changed} of ${data.specs.length} changed from the default.`}
      </p>

      {groups.map((group) => (
        <div key={group} className="mt-5" role="group" aria-labelledby={`flags-${group.replace(/\W+/g, "-").toLowerCase()}`} data-testid="flag-group" data-group={group}>
          <h3 id={`flags-${group.replace(/\W+/g, "-").toLowerCase()}`} className="border-b border-line pb-2 text-[11.5px] font-semibold uppercase tracking-[0.08em] text-ink-2">{group}</h3>
          <ul>
            {data.specs.filter((s) => s.group === group).map((spec) => {
              const key: FlagKey = spec.key;
              const value = data.values[key];
              const fallback = data.defaults[key];
              const overridden = data.overridden.includes(key);
              const costs = spec.kind === "boolean" && spec.costs === true;
              const since = overridden ? stamp(data.updatedAt[key]) : null;
              const labelId = `flag-${key.replace(/\W+/g, "-")}`;
              const disabled = busy !== null;
              return (
                <li key={key} className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-line py-3 last:border-0" data-testid="flag-row" data-key={key} data-overridden={overridden} data-value={String(value)}>
                  <div className="min-w-0 flex-1 basis-[250px]">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <span id={labelId} className="text-[14px] font-semibold" data-testid="flag-label">{labelOf(spec)}</span>
                      {costs ? <span className={cn(pill, "bg-warn-soft text-warn")} data-testid="flag-costs">Costs money</span> : null}
                      {overridden ? <span className={cn(pill, "bg-accent-soft text-accent-deep")} data-testid="flag-changed">Changed</span> : <span className={cn(pill, "bg-sunken text-ink-2")} data-testid="flag-default">Default</span>}
                    </div>
                    <p className="mt-0.5 text-[12.5px] leading-snug text-ink-2">{spec.help}</p>
                    <p className="mt-1 flex flex-wrap gap-x-1.5 font-mono text-[11px] text-ink-3">
                      {[key, data.journey.includes(key) ? "new trips" : "live", overridden ? `default ${flagValueLabel(fallback, optionsOf(spec))}` : null, since ? `changed ${since}` : null]
                        .filter((x): x is string => x != null).map((part, i) => <span key={part} className="whitespace-nowrap">{i > 0 ? "· " : ""}{part}</span>)}
                    </p>
                  </div>
                  <div className="flex shrink-0 flex-wrap items-center gap-2">
                    {spec.kind === "boolean" ? (
                      <Switch on={value === true} disabled={disabled} labelledBy={labelId} onChange={(next) => { if (next && costs) setConfirming(key); else void save(spec, next); }} />
                    ) : spec.kind === "number" ? (
                      <NumberStepper value={Number(value)} min={spec.min} max={spec.max} label={labelOf(spec)} disabled={disabled} labelledBy={labelId} onChange={(next) => void save(spec, next)} />
                    ) : (
                      <Choice value={String(value)} options={spec.options} disabled={disabled} labelledBy={labelId} onChange={(next) => void save(spec, next)} />
                    )}
                    {overridden ? (
                      <button
                        type="button" disabled={disabled} onClick={() => void save(spec, fallback)} data-testid="flag-reset"
                        aria-label={`Reset ${labelOf(spec)} to the default, ${flagValueLabel(fallback, optionsOf(spec))}`}
                        className="inline-flex h-11 items-center gap-1.5 rounded-full border border-line-strong px-3 text-[13px] font-semibold text-ink hover:bg-sunken disabled:opacity-50 desk:h-9"
                      >
                        <RotateCcw size={13} aria-hidden />Reset
                      </button>
                    ) : null}
                  </div>
                  {confirming === key ? (
                    <div role="group" aria-label={`Confirm: turn on ${labelOf(spec)}`} className="flex w-full flex-wrap items-center gap-2 rounded-2xl border border-warn/40 bg-warn-soft px-3 py-2.5" data-testid="flag-confirm">
                      <p className="min-w-0 flex-1 basis-[220px] text-[13px] leading-snug text-ink"><b className="font-semibold">This spends money.</b> {spec.help} {PAID_NOTE[key] ?? "It applies at once, to every trip the monitor checks."}</p>
                      <button
                        type="button" autoFocus disabled={disabled}
                        // Back to the switch it came from, so a keyboard user is not dropped at the top of the page.
                        onClick={(e) => { const row = e.currentTarget.closest("li"); setConfirming(null); row?.querySelector<HTMLElement>('[data-testid="flag-control"]')?.focus(); }}
                        className="inline-flex h-11 items-center rounded-full border border-line-strong bg-surface px-4 text-[13px] font-semibold text-ink hover:bg-sunken desk:h-9"
                      >
                        Keep it off
                      </button>
                      <button type="button" disabled={disabled} onClick={() => void save(spec, true)} className="inline-flex h-11 items-center rounded-full bg-ink px-4 text-[13px] font-semibold text-paper disabled:opacity-50 desk:h-9" data-testid="flag-confirm-on">Turn on, paid</button>
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </div>
      ))}

      <p aria-live="polite" className={cn("mt-3 min-h-[20px] text-[13px]", message?.tone === "error" ? "font-semibold text-ink" : "text-ink-2")} data-testid="flags-message">
        {message?.text ?? ""}
      </p>
    </section>
  );
}
