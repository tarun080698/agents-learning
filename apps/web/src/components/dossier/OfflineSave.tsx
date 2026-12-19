"use client";

import { Check, CloudDownload, Loader2, RefreshCw, Trash2, WifiOff } from "lucide-react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import Link from "next/link";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { useToast } from "@/components/ui/Toast";
import { ensureWorker, offlineSupported, removeTrip, saveTrip, savedCopy } from "@/lib/offline/offline";

type Phase = { kind: "unknown" } | { kind: "off" } | { kind: "saving"; refresh: boolean } | { kind: "saved"; at: string };

const when = (iso: string): string => {
  const d = new Date(iso);
  const today = new Date().toDateString() === d.toDateString();
  const time = d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  return today ? `today, ${time}` : `${d.toLocaleDateString(undefined, { month: "short", day: "numeric" })}, ${time}`;
};

function useOnline(): boolean {
  const [online, setOnline] = useState(true);
  useEffect(() => {
    const update = () => setOnline(navigator.onLine);
    update();
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => { window.removeEventListener("online", update); window.removeEventListener("offline", update); };
  }, []);
  return online;
}

/**
 * "Save offline" for a locked trip's dossier (Studio Plus). Saved, the whole dossier opens with no signal: on the plane,
 * at the border, in a village with one bar. A saved copy refreshes itself each time the dossier is opened online.
 * `allowed: false` shows the Plus offer instead of the button.
 */
export function OfflineSave({ tripId, allowed: given, plusHref = "/plus" }: { tripId: string; allowed?: boolean; plusHref?: string }) {
  const [phase, setPhase] = useState<Phase>({ kind: "unknown" });
  // Studio Plus decides (GET /api/commerce/plus). Until it answers, or if it cannot, the button stays available.
  const [entitled, setEntitled] = useState(true);
  useEffect(() => {
    if (given !== undefined) return;
    let alive = true;
    void fetch("/api/commerce/plus", { credentials: "same-origin" })
      .then(async (r) => (r.ok ? ((await r.json()) as { entitlements?: { offlineDossier?: boolean } }) : null))
      .then((b) => { if (alive && b?.entitlements?.offlineDossier === false) setEntitled(false); })
      .catch(() => {});
    return () => { alive = false; };
  }, [given]);
  const allowed = given ?? entitled;
  const [menu, setMenu] = useState(false);
  const online = useOnline();
  const toast = useToast();
  const reduce = useReducedMotion();
  const menuId = useId();
  const wrap = useRef<HTMLDivElement>(null);
  const refreshed = useRef(false);

  const save = useCallback(async (refresh: boolean) => {
    setMenu(false);
    setPhase({ kind: "saving", refresh });
    try {
      const copy = await saveTrip(tripId);
      setPhase({ kind: "saved", at: copy.savedAt });
      if (!refresh) toast.ok("Saved on this device. The dossier now opens without a connection.");
    } catch (err) {
      const prior = await savedCopy(tripId).catch(() => null);
      setPhase(prior ? { kind: "saved", at: prior.savedAt } : { kind: "off" });
      if (!refresh) toast.error(err instanceof Error && err.message === "signed_out" ? "Sign in again to save this trip." : "That did not save. Check your connection and try again.");
    }
  }, [tripId, toast]);

  // What is already on this device, then a quiet refresh so the saved copy matches the latest plan and app.
  useEffect(() => {
    if (!offlineSupported()) return;
    let alive = true;
    void ensureWorker();
    void savedCopy(tripId).then((copy) => {
      if (!alive) return;
      setPhase(copy ? { kind: "saved", at: copy.savedAt } : { kind: "off" });
      if (copy && navigator.onLine && !refreshed.current) {
        refreshed.current = true;
        setTimeout(() => { if (alive) void save(true); }, 2500);
      }
    }).catch(() => { if (alive) setPhase({ kind: "off" }); });
    return () => { alive = false; };
  }, [tripId, save]);

  useEffect(() => {
    if (!menu) return;
    const close = (e: Event) => {
      if (e instanceof KeyboardEvent ? e.key === "Escape" : !wrap.current?.contains(e.target as Node)) setMenu(false);
    };
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", close);
    return () => { document.removeEventListener("pointerdown", close); document.removeEventListener("keydown", close); };
  }, [menu]);

  const remove = async () => {
    setMenu(false);
    await removeTrip(tripId).catch(() => {});
    setPhase({ kind: "off" });
    toast.ok("Removed from this device.");
  };

  if (phase.kind === "unknown") return null;

  const pill = "inline-flex h-11 items-center gap-2 rounded-full px-4 text-[14px] font-semibold transition-transform duration-100 active:scale-[0.96] desk:h-11";
  const savedAt = phase.kind === "saved" ? phase.at : null;

  return (
    <>
      <div ref={wrap} className="relative" data-testid="offline-save" data-state={phase.kind}>
        {!allowed && phase.kind === "off" ? (
          <Link href={plusHref} className={`${pill} border border-line-strong hover:bg-sunken`} data-testid="offline-plus">
            <CloudDownload size={15} aria-hidden />Save offline
            <span className="rounded-full bg-accent-soft px-2 py-0.5 font-mono text-[10.5px] uppercase tracking-[0.08em] text-accent">Plus</span>
          </Link>
        ) : phase.kind === "off" ? (
          <button type="button" onClick={() => void save(false)} disabled={!online} className={`${pill} border border-line-strong hover:bg-sunken disabled:opacity-45`} title={online ? "Keep the whole dossier on this device, for when there is no signal" : "Needs a connection"} data-testid="offline-save-button">
            <CloudDownload size={15} aria-hidden />Save offline
          </button>
        ) : phase.kind === "saving" && !phase.refresh ? (
          <span className={`${pill} border border-line-strong text-ink-2`} role="status">
            <Loader2 size={15} className={reduce ? "" : "animate-spin"} aria-hidden />Saving for offline
          </span>
        ) : (
          <button
            type="button" onClick={() => setMenu((m) => !m)} aria-expanded={menu} aria-controls={menuId} aria-haspopup="menu"
            className={`${pill} bg-ok-soft text-ok hover:brightness-[0.97]`} data-testid="offline-saved"
            title={savedAt ? `Saved ${when(savedAt)}` : undefined}
          >
            {phase.kind === "saving" ? <RefreshCw size={15} className={reduce ? "" : "animate-spin"} aria-hidden /> : <Check size={15} aria-hidden />}
            Available offline
          </button>
        )}
        <AnimatePresence>
          {menu && savedAt ? (
            <motion.div
              id={menuId} role="menu" aria-label="Offline copy"
              initial={reduce ? { opacity: 0 } : { opacity: 0, y: -4, scale: 0.98 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={reduce ? { opacity: 0 } : { opacity: 0, y: -4, scale: 0.98 }}
              transition={{ duration: 0.14, ease: [0.2, 0, 0, 1] }}
              className="absolute left-0 top-[calc(100%+6px)] z-30 w-[260px] origin-top-left overflow-hidden rounded-2xl border border-line bg-surface p-1.5 shadow-[0_12px_32px_-12px_rgba(0,0,0,0.28)]"
            >
              <p className="px-3 pb-2 pt-1.5 text-[12.5px] leading-snug text-ink-3">Saved on this device {when(savedAt)}. It refreshes whenever you open the trip online.</p>
              <button type="button" role="menuitem" onClick={() => void save(true)} disabled={!online} className="flex h-11 w-full items-center gap-2.5 rounded-xl px-3 text-left text-[14px] font-semibold hover:bg-sunken disabled:opacity-45">
                <RefreshCw size={15} aria-hidden />Update now
              </button>
              <button type="button" role="menuitem" onClick={() => void remove()} className="flex h-11 w-full items-center gap-2.5 rounded-xl px-3 text-left text-[14px] font-semibold text-bad hover:bg-bad-soft">
                <Trash2 size={15} aria-hidden />Remove from this device
              </button>
            </motion.div>
          ) : null}
        </AnimatePresence>
      </div>
      <AnimatePresence>
        {!online ? (
          <motion.div
            role="status"
            initial={reduce ? { opacity: 0 } : { opacity: 0, y: 16 }}
            animate={{ opacity: 1, y: 0 }}
            exit={reduce ? { opacity: 0 } : { opacity: 0, y: 16 }}
            transition={{ duration: 0.2, ease: [0.2, 0, 0, 1] }}
            className="fixed inset-x-0 bottom-[calc(env(safe-area-inset-bottom)+16px)] z-[70] mx-auto flex w-fit max-w-[calc(100%-32px)] items-center gap-2.5 rounded-full bg-ink px-4 py-2.5 text-[13.5px] text-paper shadow-[0_12px_32px_-12px_rgba(0,0,0,0.45)]"
            data-testid="offline-notice"
          >
            <WifiOff size={15} className="shrink-0" aria-hidden />
            <span>{savedAt ? <>Offline. This is your copy from {when(savedAt)}; changes wait for a connection.</> : <>Offline. Changes wait for a connection.</>}</span>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </>
  );
}
