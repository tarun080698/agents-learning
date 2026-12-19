"use client";

import { Lock, Sparkles, Trash2, Wallet } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { z } from "zod";
import { AppHeader } from "@/components/home/AppHeader";
import { Pill } from "@/components/ui/Bits";
import { useToast } from "@/components/ui/Toast";
import { sentenceCase, titleCase } from "@/lib/format";

const Memory = z.object({ id: z.string(), key: z.string(), label: z.string(), value: z.unknown(), hard: z.boolean(), source: z.string(), confidence: z.number() });
type Memory = z.infer<typeof Memory>;
const Body = z.object({ memories: z.array(Memory) });

function showValue(v: unknown): string | null {
  if (v == null || v === true) return null;
  if (typeof v === "string" || typeof v === "number") return String(v);
  if (v === false) return "No";
  if (Array.isArray(v)) return v.map((x) => (typeof x === "string" || typeof x === "number" ? String(x) : JSON.stringify(x))).join(", ");
  return Object.entries(v as Record<string, unknown>).map(([k, x]) => `${sentenceCase(k)}: ${typeof x === "object" ? JSON.stringify(x) : String(x)}`).join(" · ");
}

/** Memories are stored with the question that was asked ("Remember that you like X?"); show the statement. */
function statement(label: string): string {
  const m = /^remember that (.+?)\??$/i.exec(label.trim());
  if (!m?.[1]) return label;
  return m[1].charAt(0).toUpperCase() + m[1].slice(1);
}

const SOURCE: Record<string, string> = { confirmed: "You confirmed this", stated: "You told me", inferred: "I noticed", memory: "From earlier trips", default: "A default", duel: "From a this-or-that", decision: "From a choice you made" };

export function Memories() {
  const router = useRouter();
  const toast = useToast();
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");
  const [items, setItems] = useState<Memory[]>([]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch("/api/memories", { cache: "no-store" });
        if (cancelled) return;
        if (res.status === 401) { router.replace("/login?next=%2Fme"); return; }
        const parsed = res.ok ? Body.safeParse(await res.json()) : null;
        if (!parsed?.success) { setState("error"); return; }
        setItems(parsed.data.memories);
        setState("ready");
      } catch { if (!cancelled) setState("error"); }
    })();
    return () => { cancelled = true; };
  }, [router]);

  const forget = async (m: Memory) => {
    const before = items;
    setItems((list) => list.filter((x) => x.id !== m.id)); // gone at once; restored if the server disagrees
    try {
      const res = await fetch(`/api/memories?id=${encodeURIComponent(m.id)}`, { method: "DELETE" });
      if (!res.ok) throw new Error("failed");
      toast.ok("Forgotten");
    } catch {
      setItems(before);
      toast.error("That could not be forgotten. Try again.");
    }
  };

  return (
    <div className="min-h-dvh">
      <AppHeader signedIn />
      <main className="mx-auto max-w-[860px] px-4 py-8 desk:px-8 desk:py-12">
        <p className="eyebrow mb-2">About you</p>
        <h1 className="font-display text-[56px] leading-[0.95] tracking-[-0.02em] desk:text-[80px]">What I know <span className="italic">about you</span></h1>
        <p className="mt-4 max-w-[58ch] text-[15px] leading-relaxed text-ink-2">These shape every trip: they pre-fill assumptions and steer the picks. Anything inferred is asked before it is kept. Delete whatever is wrong or out of date.</p>
        <nav aria-label="More about you" className="mt-5 flex flex-wrap gap-2">
          <Link href="/wrapped" className="inline-flex h-11 items-center gap-2 rounded-full border border-line-strong bg-surface px-4 text-[14px] font-semibold transition-colors hover:bg-sunken desk:h-10" data-testid="wrapped-link"><Sparkles size={15} className="text-accent" aria-hidden />Trip Wrapped: your year in trips</Link>
          <Link href="/wallet" className="inline-flex h-11 items-center gap-2 rounded-full border border-line-strong bg-surface px-4 text-[14px] font-semibold transition-colors hover:bg-sunken desk:h-10" data-testid="wallet-link"><Wallet size={15} className="text-ink-3" aria-hidden />Wallet</Link>
        </nav>

        <div className="mt-8">
          {state === "loading" ? <div className="space-y-2.5" role="status" aria-label="Loading">{[0, 1, 2].map((i) => <div key={i} className="h-[76px] animate-pulse rounded-2xl border border-line bg-sunken/60" />)}</div> : null}
          {state === "error" ? <p className="rounded-[22px] border border-dashed border-line-strong p-10 text-center text-ink-2" role="alert">Your profile could not be loaded. Refresh in a moment.</p> : null}
          {state === "ready" && items.length === 0 ? (
            <div className="rounded-[26px] border border-dashed border-line-strong p-12 text-center">
              <p className="font-display text-[30px]">Nothing yet</p>
              <p className="mx-auto mt-2 max-w-sm text-ink-2">As you plan, I will ask before remembering a preference. It shows up here.</p>
            </div>
          ) : null}
          {state === "ready" && items.length > 0 ? (
            <ul className="space-y-2.5" data-testid="memories">
              {items.map((m) => {
                const value = showValue(m.value);
                return (
                  <li key={m.id} className="flex items-center gap-4 rounded-2xl border border-line bg-surface p-4 shadow-card" data-memory={m.id}>
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-[15.5px] font-semibold">{statement(m.label)}</span>
                        {m.hard ? <Pill tone="accent" className="!px-2 !py-0.5 !text-[10.5px]"><Lock size={10} aria-hidden />Always applied</Pill> : null}
                      </div>
                      {value ? <div className="mt-0.5 truncate text-[13.5px] text-ink-2">{value}</div> : null}
                      <div className="mt-2 flex items-center gap-3 text-[12px] text-ink-3">
                        <span>{SOURCE[m.source] ?? titleCase(m.source)}</span>
                        <span className="flex items-center gap-1.5" title={`Confidence ${Math.round(m.confidence * 100)}%`}>
                          <span className="relative h-1 w-14 overflow-hidden rounded-full bg-sunken"><span className="absolute inset-0 origin-left rounded-full bg-ink-2" style={{ transform: `scaleX(${Math.min(1, Math.max(0, m.confidence))})` }} /></span>
                          <span className="font-mono tnum">{Math.round(m.confidence * 100)}%</span>
                        </span>
                      </div>
                    </div>
                    <button type="button" onClick={() => void forget(m)} aria-label={`Forget: ${m.label}`} className="tap grid size-10 shrink-0 place-items-center rounded-full text-ink-3 transition-colors hover:bg-bad-soft hover:text-bad" data-testid="forget"><Trash2 size={16} /></button>
                  </li>
                );
              })}
            </ul>
          ) : null}
        </div>
      </main>
    </div>
  );
}
