"use client";

import { Plane } from "lucide-react";
import { useState } from "react";
import { airportByCode } from "@/lib/airports";
import { cn } from "@/lib/cn";
import { patchProfile } from "@/lib/social/api";
import { writeLocalAirport } from "@/lib/social/hooks";
import { AirportSuggestions } from "../studio/AirportField";
import { Button } from "../ui/Button";

/**
 * "Where do you usually fly from?" One tap on a suggestion, or a typed code. With a profile it is saved there;
 * otherwise this browser remembers it.
 */
export function AirportSetter({ current, canSave, onSaved, onCancel, className, autoFocus }: {
  current: string | null; canSave: boolean; onSaved: (code: string) => void; onCancel?: () => void; className?: string; autoFocus?: boolean;
}) {
  const [text, setText] = useState(current ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const code = text.trim().toUpperCase();
  const valid = /^[A-Z]{3}$/.test(code);
  const known = valid ? airportByCode(code) : null;

  const save = async (value: string) => {
    const c = value.trim().toUpperCase();
    if (!/^[A-Z]{3}$/.test(c)) { setError("Use the three-letter airport code, like JFK."); return; }
    setBusy(true);
    setError(null);
    writeLocalAirport(c);
    if (canSave) {
      const res = await patchProfile({ homeAirport: c });
      // Saved in this browser either way; a profile refusal that is not about the code is not worth blocking on.
      if (!res.ok && res.code === "airport") { setBusy(false); setError(res.error); return; }
    }
    setBusy(false);
    onSaved(c);
  };

  return (
    <form className={cn("space-y-2.5", className)} onSubmit={(e) => { e.preventDefault(); void save(text); }} data-testid="airport-setter">
      <label className="flex h-12 items-center gap-2.5 rounded-2xl border border-line-strong bg-surface px-3.5 focus-within:border-ink">
        <Plane size={16} className="shrink-0 text-ink-3" aria-hidden />
        <span className="sr-only">Your home airport</span>
        <input
          value={text} onChange={(e) => { setText(e.target.value.slice(0, 40)); setError(null); }} placeholder="JFK" autoFocus={autoFocus}
          autoComplete="off" spellCheck={false} autoCapitalize="characters" enterKeyHint="done"
          className="min-w-0 flex-1 bg-transparent font-mono text-[15px] uppercase tracking-wider outline-none placeholder:normal-case placeholder:tracking-normal"
        />
        {known ? <span className="shrink-0 text-[12.5px] text-ink-3">{known.city}</span> : null}
      </label>
      <AirportSuggestions query={valid ? "" : text} current={{ airport: current }} selected={valid ? code : null} onPick={(a) => { setText(a.code); void save(a.code); }} />
      {error ? <p className="text-[13px] font-medium text-bad" role="alert">{error}</p> : null}
      <div className="flex items-center gap-2 pt-0.5">
        <Button type="submit" variant="solid" disabled={busy || !valid} className="max-desk:h-11">{busy ? "Saving…" : "Use this airport"}</Button>
        {onCancel ? <Button variant="quiet" onClick={onCancel} className="max-desk:h-11">Cancel</Button> : null}
      </div>
    </form>
  );
}
