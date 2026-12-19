import type { TickLevel, VerifiedLevel } from "@trip/protocol";
import type { CSSProperties, ReactNode } from "react";
import { VERIFIED_LABEL } from "@/components/share-kit/helpers";
import { C } from "@/components/share-kit/paint";
import { FACE } from "./fonts";
import { grainUrl, speckUrl } from "./grain";
import type { RouteData, Stat } from "./text";

/*
 * The brand's pieces for the link-preview renderer (Satori): flexbox only, no canvas, so each one is rebuilt from
 * boxes and SVG paths to match the canvas cards in share-kit/paint.ts. Same palette, same stamp, same mark.
 */

export { C };
export const INFO = "#23627f";
export const WARN = "#8f570a";
export const WARN_SOFT = "#f7e9cb";
/** Text over a photo, and the accent where the brand red is too dark to read on a scrim. */
export const ON_PHOTO = { fg: C.accentInk, fg2: "rgba(255,250,244,0.78)", rule: "rgba(255,250,244,0.3)", accent: "#ffb39c" } as const;

const abs = (o: CSSProperties = {}): CSSProperties => ({ position: "absolute", left: 0, top: 0, right: 0, bottom: 0, ...o });

/** Warm paper: flat color, a soft light from the top left, a faint vignette, then grain over everything. */
export function Paper({ children, bg = C.paper, grain = 0.6 }: { children: ReactNode; bg?: string; grain?: number }) {
  return (
    <div style={{ width: "100%", height: "100%", display: "flex", position: "relative", backgroundColor: bg, color: C.ink, fontFamily: FACE.text }}>
      <div style={abs({ backgroundImage: "radial-gradient(circle at 28% 10%, rgba(255,253,248,0.6) 0%, rgba(255,253,248,0) 62%)" })} />
      <div style={abs({ backgroundImage: "radial-gradient(ellipse at 50% 50%, rgba(27,25,21,0) 58%, rgba(27,25,21,0.08) 100%)" })} />
      {children}
      <div style={abs({ backgroundImage: `url(${grainUrl()})`, backgroundRepeat: "repeat", backgroundSize: "180px 180px", opacity: grain })} />
    </div>
  );
}

/** Absolutely placed layer that fills its parent and lays its children out in a column. */
export function Layer({ children, style }: { children: ReactNode; style?: CSSProperties }) {
  return <div style={abs({ display: "flex", flexDirection: "column", ...style })}>{children}</div>;
}

/** The sun-on-the-horizon mark (share-kit/paint.ts mark()). */
export function Mark({ size, line = C.ink, sun = C.accent }: { size: number; line?: string; sun?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32">
      <circle cx="16" cy="14" r="9" fill={sun} />
      <path d="M3 22.5H29" stroke={line} strokeWidth="2.2" strokeLinecap="round" />
      <path d="M8 27H24" stroke={line} strokeWidth="2.2" strokeLinecap="round" strokeOpacity="0.45" />
    </svg>
  );
}

export function Wordmark({ size = 30, color = C.ink, sun = C.accent }: { size?: number; color?: string; sun?: string }) {
  return (
    <div style={{ display: "flex", alignItems: "flex-end" }}>
      <Mark size={Math.round(size * 1.3)} line={color} sun={sun} />
      <div style={{ marginLeft: Math.round(size * 0.28), marginBottom: Math.round(size * 0.16), fontFamily: FACE.display, fontSize: size, lineHeight: 1, color }}>Trip Studio</div>
    </div>
  );
}

/** Small capitals in mono, tracked out: the cards' eyebrow. */
export function Eyebrow({ children, size = 18, color = C.ink3, style }: { children: ReactNode; size?: number; color?: string; style?: CSSProperties }) {
  return <div style={{ display: "flex", fontFamily: FACE.mono, fontWeight: 500, fontSize: size, lineHeight: 1.2, letterSpacing: "0.14em", textTransform: "uppercase", color, ...style }}>{children}</div>;
}

export function Arrow({ size, color }: { size: number; color: string }) {
  const w = Math.round(size * 1.05);
  const h = Math.round(size * 0.62);
  return (
    <svg width={w} height={h} viewBox="0 0 34 20" style={{ flexShrink: 0 }}>
      <path d="M2 10H31M23.5 2.5L31 10L23.5 17.5" stroke={color} strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" fill="none" />
    </svg>
  );
}

/** "JFK → Hội An 3N → Huế 2N": codes in mono, places in the text face, nights small in the accent. */
export function RouteLine({ route, size = 28, color = C.ink, nights = C.accent, arrow = C.ink3 }: { route: RouteData; size?: number; color?: string; nights?: string; arrow?: string }) {
  const items: ReactNode[] = [];
  route.stops.forEach((s, i) => {
    if (i > 0) items.push(<div key={`a${i}`} style={{ display: "flex", margin: `0 ${Math.round(size * 0.36)}px` }}><Arrow size={size} color={arrow} /></div>);
    items.push(
      <div key={`s${i}`} style={{ display: "flex", alignItems: "center", flexShrink: 0 }}>
        <div style={{ fontFamily: s.code ? FACE.mono : FACE.text, fontWeight: s.code ? 500 : 600, fontSize: s.code ? Math.round(size * 0.9) : size, letterSpacing: s.code ? "0.06em" : "-0.01em", color, lineHeight: 1.2 }}>{s.label}</div>
        {s.nights ? <div style={{ marginLeft: Math.round(size * 0.24), fontFamily: FACE.mono, fontWeight: 500, fontSize: Math.round(size * 0.66), color: nights, lineHeight: 1.2 }}>{`${s.nights}N`}</div> : null}
      </div>,
    );
  });
  if (route.more > 0) items.push(<div key="more" style={{ marginLeft: Math.round(size * 0.4), fontFamily: FACE.mono, fontSize: Math.round(size * 0.66), color: arrow, lineHeight: 1.2 }}>{`+${route.more} more`}</div>);
  return <div style={{ display: "flex", alignItems: "center", flexWrap: "nowrap" }}>{items}</div>;
}

/** The tick nobody can buy: a badge for a verified traveler, a shield for a trusted guide (as on the site). */
export function Tick({ tick, size = 24, color }: { tick: TickLevel | null; size?: number; color?: string }) {
  if (!tick) return null;
  const guide = tick === "trusted_guide";
  const stroke = color ?? (guide ? C.accent : INFO);
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" style={{ flexShrink: 0 }}>
      {guide
        ? <path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z" stroke={stroke} strokeWidth="2.2" fill="none" strokeLinecap="round" strokeLinejoin="round" />
        : <path d="M3.85 8.62a4 4 0 0 1 4.78-4.77 4 4 0 0 1 6.74 0 4 4 0 0 1 4.78 4.78 4 4 0 0 1 0 6.74 4 4 0 0 1-4.77 4.78 4 4 0 0 1-6.75 0 4 4 0 0 1-4.78-4.77 4 4 0 0 1 0-6.76Z" stroke={stroke} strokeWidth="2.2" fill="none" strokeLinecap="round" strokeLinejoin="round" />}
      <path d={guide ? "m9 12 2 2 4-4" : "m16 9-5.5 5.5L8 12"} stroke={stroke} strokeWidth="2.2" fill="none" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** Sample content made by the team keeps its label everywhere it travels, link previews included. */
export function DemoPill({ size = 16 }: { size?: number }) {
  return (
    <div style={{ display: "flex", alignItems: "center", backgroundColor: WARN_SOFT, color: WARN, borderRadius: 999, padding: `${Math.round(size * 0.4)}px ${Math.round(size * 0.85)}px ${Math.round(size * 0.4)}px ${Math.round(size * 0.65)}px`, fontFamily: FACE.text, fontWeight: 600, fontSize: size, letterSpacing: "0.1em", textTransform: "uppercase", lineHeight: 1 }}>
      <svg width={Math.round(size * 1.05)} height={Math.round(size * 1.05)} viewBox="0 0 24 24" style={{ marginRight: Math.round(size * 0.38) }}>
        <path d="M14 2v6a2 2 0 0 0 .245.96l5.51 10.08A2 2 0 0 1 18 22H6a2 2 0 0 1-1.755-2.96l5.51-10.08A2 2 0 0 0 10 8V2M6.453 15h11.094M8.5 2h7" stroke={WARN} strokeWidth="2.2" fill="none" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
      Demo
    </div>
  );
}

/**
 * The verified stamp (share-kit/paint.ts stamp()): two rings, the promise lettered round the top, the word knocked
 * out of a band, worn ink. `knock` is the color the word shows in (the paper under the stamp).
 */
export function Stamp({ level, r, color = C.accent, knock = C.paper, rotate = -12, backing }: { level: VerifiedLevel; r: number; color?: string; knock?: string; rotate?: number; backing?: string }) {
  const label = VERIFIED_LABEL[level];
  const pad = backing ? Math.round(r * 0.16) : 4;
  const size = Math.ceil(r * 2 + pad * 2);
  const c = size / 2;
  const chars = [...`${label.ring} · TRIP STUDIO · `];
  const fs = Math.round(r * 0.13);
  const circle = (rad: number, o: CSSProperties): CSSProperties => ({ position: "absolute", left: c - rad, top: c - rad, width: rad * 2, height: rad * 2, borderRadius: rad, ...o });
  const dot = (dx: number, dy: number, k: string) => <div key={k} style={circle(r * 0.035, { left: c + dx - r * 0.035, top: c + dy - r * 0.035, backgroundColor: color })} />;
  return (
    <div style={{ display: "flex", position: "relative", width: size, height: size, transform: `rotate(${rotate}deg)`, flexShrink: 0 }}>
      {backing ? <div style={circle(c, { backgroundColor: backing, boxShadow: "0 10px 28px rgba(16,14,12,0.32)" })} /> : null}
      <div style={circle(r, { border: `${Math.max(2, Math.round(r * 0.045))}px solid ${color}` })} />
      <div style={circle(r * 0.8, { border: `${Math.max(1, Math.round(r * 0.02))}px solid ${color}` })} />
      {chars.map((ch, i) => (
        <div key={i} style={{ position: "absolute", left: c - fs / 2, top: c - fs * 0.62, width: fs, height: fs * 1.24, display: "flex", justifyContent: "center", alignItems: "center", fontFamily: FACE.mono, fontWeight: 500, fontSize: fs, lineHeight: 1, color, transform: `rotate(${(i * 360) / chars.length}deg) translateY(${-r * 0.9}px)` }}>{ch}</div>
      ))}
      <div style={{ position: "absolute", left: c - r * 0.92, top: c - r * 0.25, width: r * 1.84, height: r * 0.5, backgroundColor: color, display: "flex", alignItems: "center", justifyContent: "center" }}>
        <div style={{ fontFamily: FACE.display, fontSize: Math.round(r * 0.42), lineHeight: 1, letterSpacing: "0.02em", color: knock, marginTop: Math.round(r * 0.04) }}>{label.word.toUpperCase()}</div>
      </div>
      {dot(-r * 0.55, r * 0.48, "a")}{dot(r * 0.55, r * 0.48, "b")}{dot(-r * 0.55, -r * 0.48, "c")}{dot(r * 0.55, -r * 0.48, "d")}
      <div style={circle(r + 3, { backgroundImage: `url(${speckUrl(backing ?? knock)})`, backgroundRepeat: "repeat", backgroundSize: "96px 96px" })} />
    </div>
  );
}

/** A row of figures with mono labels under them, hairlines between (the ticket stub on the cost card). */
export function Stats({ stats, size = 52, color = C.ink, label = C.ink3, rule = C.lineStrong }: { stats: readonly Stat[]; size?: number; color?: string; label?: string; rule?: string }) {
  return (
    <div style={{ display: "flex", alignItems: "stretch" }}>
      {stats.map((s, i) => (
        <div key={s.label + i} style={{ display: "flex", alignItems: "stretch" }}>
          {i > 0 ? <div style={{ width: 1.5, backgroundColor: rule, margin: `4px ${Math.round(size * 0.6)}px` }} /> : null}
          <div style={{ display: "flex", flexDirection: "column" }}>
            <div style={{ fontFamily: FACE.display, fontSize: size, lineHeight: 1, color }}>{s.value}</div>
            <div style={{ marginTop: Math.round(size * 0.2), fontFamily: FACE.mono, fontWeight: 500, fontSize: Math.round(size * 0.3), letterSpacing: "0.14em", textTransform: "uppercase", color: label, lineHeight: 1.2 }}>{s.label}</div>
          </div>
        </div>
      ))}
    </div>
  );
}

/** Words that wrap as a title, each its own box so one can be set apart (italic, accent). */
export function Words({ words, size, color = C.ink, lineHeight = 1.04, style }: { words: readonly { text: string; italic?: boolean; color?: string }[]; size: number; color?: string; lineHeight?: number; style?: CSSProperties }) {
  return (
    <div style={{ display: "flex", flexWrap: "wrap", alignItems: "baseline", ...style }}>
      {words.map((w, i) => (
        <div key={i} style={{ fontFamily: FACE.display, fontStyle: w.italic ? "italic" : "normal", fontSize: size, lineHeight, letterSpacing: "-0.01em", color: w.color ?? color, marginRight: i < words.length - 1 ? Math.round(size * 0.24) : 0 }}>{w.text}</div>
      ))}
    </div>
  );
}

/** Splits a phrase into title words. */
export const words = (s: string, o: { italic?: boolean; color?: string } = {}): { text: string; italic?: boolean; color?: string }[] =>
  s.trim().split(/\s+/).filter(Boolean).map((text) => ({ text, ...o }));
