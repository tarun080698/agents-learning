import { cn } from "@/lib/cn";

export function ProgressRing({ value, total, size = 38, stroke = 3.5, className, children }: { value: number; total: number; size?: number; stroke?: number; className?: string; children?: React.ReactNode }) {
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const pct = total > 0 ? Math.min(1, Math.max(0, value / total)) : 0;
  const done = total > 0 && value >= total;
  return (
    <div
      className={cn("relative grid shrink-0 place-items-center", className)}
      style={{ width: size, height: size }}
      role="progressbar" aria-valuemin={0} aria-valuemax={total} aria-valuenow={value}
      aria-label={`${value} of ${total} decisions made`}
    >
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="-rotate-90">
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--line)" strokeWidth={stroke} />
        <circle
          cx={size / 2} cy={size / 2} r={r} fill="none"
          stroke={done ? "var(--ok)" : "var(--accent)"} strokeWidth={stroke} strokeLinecap="round"
          strokeDasharray={c} strokeDashoffset={c * (1 - pct)}
          style={{ transition: "stroke-dashoffset 600ms cubic-bezier(0.22,1,0.36,1), stroke 300ms" }}
        />
      </svg>
      <span className="absolute inset-0 grid place-items-center font-mono text-[10px] font-medium tnum text-ink">{children}</span>
    </div>
  );
}
