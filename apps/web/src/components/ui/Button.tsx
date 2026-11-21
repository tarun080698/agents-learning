"use client";

import type { ButtonHTMLAttributes, ReactNode } from "react";
import { cn } from "@/lib/cn";

type Variant = "primary" | "solid" | "outline" | "quiet" | "danger";
type Size = "sm" | "md" | "lg";

const VARIANT: Record<Variant, string> = {
  primary: "bg-accent text-accent-ink hover:bg-accent-deep shadow-[0_1px_0_rgb(255_255_255/0.25)_inset,0_6px_14px_-8px_var(--accent)]",
  solid: "bg-ink text-paper hover:opacity-90",
  outline: "border border-line-strong text-ink hover:bg-sunken",
  quiet: "text-ink-2 hover:text-ink hover:bg-sunken",
  danger: "border border-line-strong text-bad hover:bg-bad-soft",
};
const SIZE: Record<Size, string> = {
  sm: "h-8 px-3 text-[13px] gap-1.5",
  md: "h-10 px-4 text-[14px] gap-2",
  lg: "h-12 px-6 text-[15px] gap-2.5",
};

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant;
  size?: Size;
  icon?: ReactNode;
  kbd?: string;
}

export function Button({ variant = "outline", size = "md", icon, kbd, className, children, type, ...rest }: ButtonProps) {
  return (
    <button
      type={type ?? "button"}
      className={cn(
        "tap inline-flex select-none items-center justify-center whitespace-nowrap rounded-full font-semibold tracking-[-0.005em]",
        "transition-[transform,background-color,opacity] duration-100 active:scale-[0.96] disabled:opacity-45 disabled:active:scale-100",
        VARIANT[variant], SIZE[size], className,
      )}
      {...rest}
    >
      {icon ? <span className="-ml-0.5 shrink-0" aria-hidden>{icon}</span> : null}
      {children}
      {kbd ? <kbd className="ml-0.5 hidden border-current/30 bg-transparent text-current opacity-70 desk:inline-block">{kbd}</kbd> : null}
    </button>
  );
}

export interface ChipProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  selected?: boolean;
  icon?: ReactNode;
  tone?: "default" | "accent";
}

/** A tappable pill for answers, refinements and filters. */
export function Chip({ selected, icon, tone = "default", className, children, type, ...rest }: ChipProps) {
  return (
    <button
      type={type ?? "button"}
      aria-pressed={selected}
      className={cn(
        "tap inline-flex h-9 select-none items-center gap-1.5 whitespace-nowrap rounded-full border px-3.5 text-[13.5px] font-medium",
        "transition-[transform,background-color,border-color,color] duration-100 active:scale-[0.95] disabled:opacity-45",
        selected
          ? "border-ink bg-ink text-paper"
          : tone === "accent"
            ? "border-accent/40 bg-accent-soft text-accent-deep hover:border-accent"
            : "border-line-strong bg-surface text-ink hover:border-ink",
        className,
      )}
      {...rest}
    >
      {icon ? <span className="-ml-0.5 shrink-0 opacity-80" aria-hidden>{icon}</span> : null}
      {children}
    </button>
  );
}
