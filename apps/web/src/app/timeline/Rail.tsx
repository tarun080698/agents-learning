"use client";

import type { FeedItem } from "@trip/protocol";
import { ArrowRight, Bookmark, Heart, Plus, X } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import { Photo } from "@/components/ui/Photo";
import { airportByCode } from "@/lib/airports";
import { addWish, fetchWishlist, removeWish, savedPosts, type Wish } from "@/lib/social/api";
import { coverOf, perPerson } from "@/lib/social/format";

function Card({ eyebrow, children, action }: { eyebrow: string; children: React.ReactNode; action?: React.ReactNode }) {
  return (
    <section className="rounded-[22px] border border-line bg-surface p-4 shadow-card">
      <div className="mb-2.5 flex items-center justify-between gap-2"><h2 className="eyebrow">{eyebrow}</h2>{action}</div>
      {children}
    </section>
  );
}

function Wishlist() {
  const [items, setItems] = useState<Wish[] | null>(null);
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { void fetchWishlist().then((r) => setItems(r.ok ? r.data.items : [])); }, []);
  const add = async () => {
    const v = text.trim();
    if (!v) return;
    setText("");
    const res = await addWish(v);
    if (res.ok) { setItems(res.data.items); setError(null); } else { setText(v); setError(res.error); }
  };
  const remove = async (key: string) => {
    const before = items;
    setItems((l) => (l ?? []).filter((w) => w.key !== key));
    const res = await removeWish(key);
    if (res.ok) setItems(res.data.items); else setItems(before);
  };
  return (
    <Card eyebrow="Wishlist">
      {items == null ? <div className="flex gap-1.5"><div className="skeleton h-8 w-20 rounded-full" /><div className="skeleton h-8 w-24 rounded-full" /></div> : null}
      {items && items.length === 0 ? <p className="mb-2.5 text-[13px] leading-snug text-ink-3">Places you want to go. Trips to them rise in For you.</p> : null}
      {items && items.length > 0 ? (
        <ul className="mb-2.5 flex flex-wrap gap-1.5">
          {items.map((w) => (
            <li key={w.key} className="inline-flex h-8 items-center gap-1 rounded-full bg-sunken pl-3 pr-1 text-[13px] font-medium text-ink">
              {w.label}
              <button type="button" onClick={() => void remove(w.key)} aria-label={`Remove ${w.label}`} className="tap grid size-6 place-items-center rounded-full text-ink-3 hover:bg-line hover:text-ink"><X size={12} /></button>
            </li>
          ))}
        </ul>
      ) : null}
      <form className="flex items-center gap-1.5" onSubmit={(e) => { e.preventDefault(); void add(); }}>
        <input value={text} onChange={(e) => setText(e.target.value.slice(0, 80))} placeholder="Add a place" aria-label="Add a place to your wishlist" className="h-9 min-w-0 flex-1 rounded-full border border-line-strong bg-paper/60 px-3.5 text-[13.5px] outline-none focus:border-ink" />
        <button type="submit" disabled={!text.trim()} aria-label="Add to wishlist" className="grid size-9 shrink-0 place-items-center rounded-full bg-ink text-paper transition-[transform,opacity] active:scale-90 disabled:opacity-35"><Plus size={15} /></button>
      </form>
      {error ? <p className="mt-1.5 text-[12.5px] text-bad" role="alert">{error}</p> : null}
    </Card>
  );
}

function Saved() {
  const [items, setItems] = useState<FeedItem[] | null>(null);
  useEffect(() => { void savedPosts().then((r) => setItems(r.ok ? r.data.items : [])); }, []);
  return (
    <Card eyebrow="Saved" action={items && items.length > 0 ? <Link href="/u/me?tab=saved" className="inline-flex items-center gap-1 text-[12.5px] font-semibold text-ink-2 hover:text-ink">All <ArrowRight size={12} aria-hidden /></Link> : null}>
      {items == null ? <div className="space-y-2">{[0, 1].map((i) => <div key={i} className="flex gap-2.5"><div className="skeleton size-11 rounded-xl" /><div className="flex-1 space-y-1.5 pt-1"><div className="skeleton h-3 w-28 rounded-full" /><div className="skeleton h-2.5 w-16 rounded-full" /></div></div>)}</div> : null}
      {items && items.length === 0 ? <p className="flex items-start gap-2 text-[13px] leading-snug text-ink-3"><Bookmark size={14} className="mt-0.5 shrink-0" aria-hidden />Tap the bookmark on any trip to keep it here.</p> : null}
      {items && items.length > 0 ? (
        <ul className="space-y-1">
          {items.slice(0, 4).map((it) => (
            <li key={it.id}>
              <Link href={`/share/${encodeURIComponent(it.shareToken)}`} className="-mx-1.5 flex items-center gap-2.5 rounded-xl p-1.5 hover:bg-sunken">
                <Photo src={coverOf(it)} alt="" seed={it.summary.title} kind="trip" bare className="size-11 shrink-0 rounded-xl" />
                <span className="min-w-0 leading-tight"><span className="block truncate text-[13.5px] font-semibold">{it.summary.title}</span><span className="block truncate text-[12px] text-ink-3 tnum">{[`${it.summary.nights} nights`, perPerson(it.summary) ? `${perPerson(it.summary)} pp` : null].filter(Boolean).join(" · ")}</span></span>
              </Link>
            </li>
          ))}
        </ul>
      ) : null}
    </Card>
  );
}

/** Desktop only: the reader's own context beside the feed. Phones reach the same things from the tabs and the profile. */
export function TimelineRail({ signedIn, hasProfile, airport, onChangeAirport }: { signedIn: boolean; hasProfile: boolean; airport: string | null; onChangeAirport: () => void }) {
  const a = airportByCode(airport);
  return (
    <aside className="hidden desk:block" aria-label="Your timeline">
      <div className="sticky top-6 space-y-4 pt-10">
        <Card eyebrow="Your airport" action={<button type="button" onClick={onChangeAirport} className="text-[12.5px] font-semibold text-ink-2 underline decoration-line-strong underline-offset-2 hover:text-ink">{airport ? "Change" : "Set"}</button>}>
          {airport ? (
            <div className="flex items-baseline gap-2.5"><span className="font-mono text-[30px] font-medium leading-none tracking-wider">{airport}</span><span className="truncate text-[13.5px] text-ink-2">{a ? `${a.city} · ${a.name}` : ""}</span></div>
          ) : (
            <p className="text-[13px] leading-snug text-ink-3">Set it to see trips that started where you start.</p>
          )}
          {!hasProfile && airport ? <p className="mt-2 text-[12px] text-ink-3">Remembered in this browser.</p> : null}
        </Card>
        {signedIn ? <Wishlist /> : null}
        {signedIn ? <Saved /> : (
          <Card eyebrow="Make it yours">
            <p className="text-[13.5px] leading-snug text-ink-2">Sign in to save trips, keep a wishlist and copy any trip here in one tap.</p>
            <Link href="/login?next=%2Ftimeline" className="mt-3 inline-flex h-9 items-center rounded-full bg-ink px-4 text-[13px] font-semibold text-paper">Sign in</Link>
          </Card>
        )}
        <section className="px-1 text-[12.5px] leading-relaxed text-ink-3">
          <p className="mb-1 flex items-center gap-1.5 font-semibold text-ink-2"><Heart size={13} aria-hidden />How this timeline works</p>
          Real trips, ranked by how often people copy and save them. Verified trips rise a little. Nobody pays to be here, and posts that earn their author money say so.
        </section>
      </div>
    </aside>
  );
}
