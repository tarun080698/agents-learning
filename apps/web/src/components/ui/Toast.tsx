"use client";

import { AlertTriangle, Check, X } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from "react";

type Tone = "error" | "ok";
interface ToastItem { id: number; tone: Tone; text: string }
interface ToastApi { error: (text: string) => void; ok: (text: string) => void }

const Ctx = createContext<ToastApi>({ error: () => {}, ok: () => {} });

export function useToast(): ToastApi {
  return useContext(Ctx);
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const next = useRef(0);

  const dismiss = useCallback((id: number) => setItems((list) => list.filter((t) => t.id !== id)), []);
  const push = useCallback((tone: Tone, text: string) => {
    const id = ++next.current;
    setItems((list) => [...list.slice(-2), { id, tone, text }]);
    setTimeout(() => dismiss(id), tone === "error" ? 6000 : 2600);
  }, [dismiss]);

  const api = useMemo<ToastApi>(() => ({ error: (t) => push("error", t), ok: (t) => push("ok", t) }), [push]);

  return (
    <Ctx.Provider value={api}>
      {children}
      <div className="pointer-events-none fixed inset-x-0 bottom-[calc(env(safe-area-inset-bottom)+148px)] z-[80] flex flex-col items-center gap-2 px-4 desk:bottom-6" data-testid="toasts">
        <AnimatePresence>
          {items.map((t) => (
            <motion.div
              key={t.id}
              role={t.tone === "error" ? "alert" : "status"}
              initial={{ opacity: 0, y: 12, scale: 0.98 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 6 }}
              transition={{ duration: 0.18 }}
              className="pointer-events-auto flex max-w-[min(92vw,440px)] items-center gap-2.5 rounded-full bg-ink py-2 pl-3 pr-2 text-[13.5px] text-paper shadow-pop"
            >
              <span className={t.tone === "error" ? "text-accent" : "text-paper opacity-80"} aria-hidden>
                {t.tone === "error" ? <AlertTriangle size={15} /> : <Check size={15} />}
              </span>
              <span className="min-w-0">{t.text}</span>
              <button type="button" onClick={() => dismiss(t.id)} aria-label="Dismiss" className="tap grid size-6 shrink-0 place-items-center rounded-full opacity-70 hover:opacity-100">
                <X size={13} />
              </button>
            </motion.div>
          ))}
        </AnimatePresence>
      </div>
    </Ctx.Provider>
  );
}
