import type { Price, Source } from "@trip/protocol";
import { ExternalLink } from "lucide-react";
import { cn } from "@/lib/cn";
import { checkedAt } from "@/lib/format";

const FRESH: Record<Price["freshness"], { label: string; cls: string }> = {
  live: { label: "Live price", cls: "bg-ok-soft text-ok" },
  recent: { label: "Recent", cls: "bg-info-soft text-info" },
  estimate: { label: "Estimate", cls: "bg-warn-soft text-warn" },
};

/** Status is always text plus colour. */
export function Freshness({ freshness, at, className }: { freshness: Price["freshness"]; at?: string | null; className?: string }) {
  const f = FRESH[freshness];
  const when = checkedAt(at);
  return (
    <span className={cn("inline-flex items-center gap-1.5 rounded-full px-2 py-[3px] text-[11px] font-semibold", f.cls, className)} title={when ? `${f.label}, ${when}` : f.label}>
      <span className="size-1.5 rounded-full bg-current" aria-hidden />
      {f.label}
      {when ? <span className="font-normal opacity-80">· {when}</span> : null}
    </span>
  );
}

export function Pill({ tone = "neutral", children, className }: { tone?: "neutral" | "ok" | "warn" | "bad" | "info" | "accent"; children: React.ReactNode; className?: string }) {
  const cls = {
    neutral: "bg-sunken text-ink-2", ok: "bg-ok-soft text-ok", warn: "bg-warn-soft text-warn", bad: "bg-bad-soft text-bad",
    info: "bg-info-soft text-info", accent: "bg-accent-soft text-accent-deep",
  }[tone];
  return <span className={cn("inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[12px] font-semibold", cls, className)}>{children}</span>;
}

function host(url: string): string {
  try { return new URL(url).hostname.replace(/^www\./, ""); } catch { return url; }
}

export function Sources({ sources, className }: { sources: Source[]; className?: string }) {
  if (sources.length === 0) return null;
  return (
    <div className={cn("flex flex-wrap items-center gap-x-3 gap-y-1 text-[11.5px] text-ink-3", className)}>
      <span className="eyebrow !text-[9.5px]">Sources</span>
      {sources.slice(0, 3).map((s) => (
        <a key={s.url} href={s.url} target="_blank" rel="noreferrer noopener" className="inline-flex items-center gap-1 underline decoration-line-strong underline-offset-2 hover:text-ink" title={s.title}>
          {host(s.url)} <ExternalLink size={10} aria-hidden />
        </a>
      ))}
    </div>
  );
}
