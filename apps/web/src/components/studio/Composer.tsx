"use client";

import { ArrowUp, Sparkles, Undo2 } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { cn } from "@/lib/cn";

export function Composer({ onSay, onExpress, onUndo, canExpress, canUndo, ready, className, above }: {
  onSay: (text: string) => void; onExpress: () => void; onUndo: () => void; canExpress: boolean; canUndo: boolean; ready: boolean; className?: string;
  /** Notices that belong with the composer: a first-visit tip, a paused-research explanation. */
  above?: ReactNode;
}) {
  const [text, setText] = useState("");
  const ref = useRef<HTMLTextAreaElement>(null);

  const send = () => {
    const t = text.trim();
    if (!t) return;
    setText("");
    onSay(t);
    requestAnimationFrame(() => { if (ref.current) ref.current.style.height = "auto"; });
  };

  // "/" jumps to the composer from anywhere, "u" undoes (when not typing).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const el = e.target as HTMLElement | null;
      const typing = el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable);
      if (typing) return;
      if (e.key === "/") { e.preventDefault(); ref.current?.focus(); }
      if (e.key.toLowerCase() === "u" && canUndo) { e.preventDefault(); onUndo(); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [canUndo, onUndo]);

  const quick = "inline-flex h-11 shrink-0 items-center gap-1.5 rounded-full border px-3.5 text-[13px] font-semibold transition-[transform,background-color,border-color] duration-100 active:scale-95 disabled:opacity-40 disabled:active:scale-100 desk:h-9";

  return (
    <div className={cn("border-t border-line bg-paper/95 px-3 pb-[calc(env(safe-area-inset-bottom)+10px)] pt-2.5 backdrop-blur-md desk:px-6 desk:pb-4 desk:pt-3", className)} data-testid="composer">
      {above ? <div className="mx-auto mb-2 flex w-full max-w-[720px] flex-col gap-2 empty:hidden">{above}</div> : null}
      <div className="mx-auto flex w-full max-w-[720px] flex-col gap-2 desk:flex-row desk:items-end">
        <div className="order-2 flex items-end gap-2 rounded-[24px] border border-line-strong bg-surface py-1.5 pl-4 pr-1.5 shadow-card focus-within:border-ink has-[textarea:focus-visible]:outline-2 has-[textarea:focus-visible]:outline-offset-2 has-[textarea:focus-visible]:outline-accent desk:order-1 desk:flex-1">
          <textarea
            ref={ref} value={text} rows={1}
            onChange={(e) => { setText(e.target.value); e.target.style.height = "auto"; e.target.style.height = `${Math.min(e.target.scrollHeight, 120)}px`; }}
            onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send(); } }}
            placeholder={ready ? "Change something: add a night…" : "Ask, refine, or say “you pick”…"}
            aria-label="Message the Concierge" enterKeyHint="send"
            className="max-h-[120px] min-h-[32px] min-w-0 flex-1 resize-none self-center bg-transparent py-1.5 text-[15px] leading-snug outline-none placeholder:overflow-hidden placeholder:text-ellipsis placeholder:whitespace-nowrap"
          />
          <button type="button" onClick={send} disabled={!text.trim()} aria-label="Send" className="grid size-11 shrink-0 place-items-center rounded-full bg-ink text-paper desk:size-9 transition-[transform,opacity] duration-100 active:scale-90 disabled:opacity-25" data-testid="send">
            <ArrowUp size={17} strokeWidth={2.6} />
          </button>
        </div>
        <div className={cn("order-1 flex gap-2 overflow-x-auto no-scrollbar desk:order-2 desk:pb-[5px]", !canExpress && !canUndo && "hidden")} data-testid="quick-actions">
          <button type="button" onClick={onExpress} disabled={!canExpress} className={cn(quick, "border-ink bg-ink text-paper hover:opacity-90")} title="The crew makes every remaining choice, then shows you the plan to approve" data-testid="express">
            <Sparkles size={14} aria-hidden />Plan it for me
          </button>
          <button type="button" onClick={onUndo} disabled={!canUndo} className={cn(quick, "border-line-strong bg-surface text-ink hover:border-ink")} data-testid="undo">
            <Undo2 size={14} aria-hidden />Undo
          </button>
        </div>
      </div>
    </div>
  );
}
