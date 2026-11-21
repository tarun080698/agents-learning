import type { Price, Source } from "@trip/protocol";
import { ChevronDown, ExternalLink } from "lucide-react";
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
    <span className={cn("inline-flex items-center gap-1.5 rounded-full px-2 py-[3px] text-[11px] font-semibold", f.cls, className)} title={when ? `${f.label}, ${when}` : f.label} data-freshness={freshness}>
      <span className="size-1.5 rounded-full bg-current" aria-hidden />
      {f.label}
      {when ? <span className="font-normal">· {when}</span> : null}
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
      {sources.filter((s, i) => sources.findIndex((x) => x.url === s.url) === i).slice(0, 3).map((s) => (
        <a key={s.url} href={s.url} target="_blank" rel="noreferrer noopener" className="tap inline-flex items-center gap-1 underline decoration-line-strong underline-offset-2 hover:text-ink" title={s.title}>
          {host(s.url)} <ExternalLink size={10} aria-hidden />
        </a>
      ))}
    </div>
  );
}

function safeHref(url: string): string | null {
  try { const u = new URL(url); return u.protocol === "https:" || u.protocol === "http:" ? u.toString() : null; } catch { return null; }
}

/** "Sources · 3" that opens to the list of links an option was built from. Closed by default: there when wanted. */
export function SourcesDisclosure({ sources, className }: { sources: Source[]; className?: string }) {
  const links = sources.map((s) => ({ ...s, href: safeHref(s.url) })).filter((s): s is Source & { href: string } => s.href != null);
  const unique = links.filter((s, i) => links.findIndex((x) => x.href === s.href) === i);
  if (unique.length === 0) return null;
  return (
    <details className={cn("group/src min-w-0 text-[12px]", className)} data-testid="sources">
      <summary className="tap inline-flex h-7 cursor-pointer list-none items-center gap-1 rounded-full pr-1.5 font-medium text-ink-3 outline-offset-2 hover:text-ink [&::-webkit-details-marker]:hidden">
        Sources <span className="tnum">· {unique.length}</span>
        <ChevronDown size={12} className="transition-transform group-open/src:rotate-180" aria-hidden />
      </summary>
      <ul className="mt-1 border-l border-line pl-2.5 desk:space-y-1">
        {unique.slice(0, 6).map((s) => (
          <li key={s.href} className="min-w-0">
            <a href={s.href} target="_blank" rel="noreferrer noopener" className="group/link flex min-w-0 items-baseline gap-1.5 leading-snug text-ink-2 hover:text-ink max-desk:min-h-11 max-desk:items-center" title={s.title}>
              <span className="min-w-0 truncate underline decoration-line-strong underline-offset-2">{s.title?.trim() || host(s.url)}</span>
              <span className="shrink-0 text-[10.5px] text-ink-3">{host(s.url)}</span>
              <ExternalLink size={10} className="shrink-0 self-center text-ink-3" aria-hidden />
            </a>
          </li>
        ))}
      </ul>
    </details>
  );
}
