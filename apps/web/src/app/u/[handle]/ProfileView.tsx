"use client";

import type { FeedItem, Profile, ProfileCard } from "@trip/protocol";
import { Bookmark, BookOpen, MoreHorizontal, PencilLine, Plane, Send, Sparkles, VolumeX, Volume2, Wallet } from "lucide-react";
import { motion, useReducedMotion } from "motion/react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { AppHeader } from "@/components/home/AppHeader";
import { Avatar, Byline, Tick } from "@/components/social/Bits";
import { CopySheet, forkSourceOf, useCopyIntent, type ForkSource } from "@/components/social/CopySheet";
import { Segmented } from "@/components/social/Nav";
import { Panel } from "@/components/social/Panel";
import { PostCard, PostCardSkeleton } from "@/components/social/PostCard";
import { useToast } from "@/components/ui/Toast";
import { airportByCode } from "@/lib/airports";
import { cn } from "@/lib/cn";
import { plural } from "@/lib/format";
import { fetchPeople, savedPosts, setMute } from "@/lib/social/api";
import { count, fromHref, monthYear } from "@/lib/social/format";
import { EditProfileSheet } from "./EditProfile";

function Stat({ label, value, sub, title }: { label: string; value: number; sub?: string | null; title?: string }) {
  return (
    <div className="min-w-0 px-3 first:pl-0" title={title}>
      <div className="eyebrow !text-[9.5px]">{label}</div>
      <div className="mt-1 font-display text-[30px] leading-none tnum desk:text-[36px]">{count(value)}</div>
      {sub ? <div className="mt-1 truncate text-[11.5px] text-ink-3 tnum">{sub}</div> : null}
    </div>
  );
}

function PeopleSheet({ handle, which, onClose }: { handle: string; which: "followers" | "following" | null; onClose: () => void }) {
  const [people, setPeople] = useState<ProfileCard[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!which) return;
    setPeople(null);
    setError(null);
    void fetchPeople(handle, which).then((r) => { if (r.ok) setPeople(r.data.people); else setError(r.error); });
  }, [handle, which]);
  return (
    <Panel open={which != null} onClose={onClose} title={which === "followers" ? "Followers" : "Following"} eyebrow={which === "followers" ? "Copied a trip and locked it" : "Their trips land in Following"}>
      {people == null && !error ? <div className="space-y-3 py-2">{[0, 1, 2].map((i) => <div key={i} className="flex items-center gap-3"><div className="skeleton size-10 rounded-full" /><div className="skeleton h-3 w-40 rounded-full" /></div>)}</div> : null}
      {error ? <p className="py-6 text-center text-ink-2" role="alert">{error}</p> : null}
      {people && people.length === 0 ? <p className="py-6 text-center text-[14px] text-ink-2">{which === "followers" ? "Nobody yet. People follow by copying a trip and locking their copy." : "Nobody yet. Copying a trip and locking it follows its author."}</p> : null}
      {people && people.length > 0 ? (
        <ul className="divide-y divide-line">
          {people.map((p) => (
            <li key={p.userId} className="flex items-center gap-3 py-2.5">
              <Link href={`/u/${p.handle}`} onClick={onClose} className="shrink-0 rounded-full"><Avatar person={p} size={40} /></Link>
              <div className="min-w-0 text-[14px]"><Byline person={p} /></div>
            </li>
          ))}
        </ul>
      ) : null}
    </Panel>
  );
}

function OthersMenu({ profile, onMuted }: { profile: Profile; onMuted: (m: boolean) => void }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const router = useRouter();
  const box = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    // a menu takes focus when it opens and gives it back on Escape
    box.current?.querySelector<HTMLElement>("[role=menuitem]")?.focus();
    const away = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") { setOpen(false); trigger.current?.focus(); }
      if (e.key === "Tab") setOpen(false);
    };
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", key);
    return () => { document.removeEventListener("pointerdown", away); document.removeEventListener("keydown", key); };
  }, [open]);
  const toggle = async () => {
    if (!profile.viewer.signedIn) { router.push(`/login?next=${encodeURIComponent(`/u/${profile.handle}`)}`); return; }
    setBusy(true);
    const want = !profile.viewer.muted;
    const res = await setMute(profile.handle, want);
    setBusy(false);
    setOpen(false);
    if (!res.ok) { toast.error(res.error); return; }
    onMuted(res.data.muted);
    toast.ok(res.data.muted ? `Muted @${profile.handle}. Their trips leave your Following tab.` : `Unmuted @${profile.handle}.`);
  };
  return (
    <div ref={box} className="relative">
      <button ref={trigger} type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} aria-haspopup="menu" aria-label="More" className="grid size-11 place-items-center rounded-full border border-line-strong text-ink-2 hover:bg-sunken hover:text-ink desk:size-10" data-testid="profile-menu"><MoreHorizontal size={18} /></button>
      {open ? (
        <div role="menu" className="anim-rise absolute right-0 top-[calc(100%+6px)] z-30 w-[260px] overflow-hidden rounded-2xl border border-line bg-surface p-1.5 shadow-pop">
          <button type="button" role="menuitem" disabled={busy} onClick={() => void toggle()} className="flex w-full items-start gap-3 rounded-xl px-3 py-2.5 text-left hover:bg-sunken disabled:opacity-50" data-testid="mute">
            {profile.viewer.muted ? <Volume2 size={17} className="mt-0.5 shrink-0" aria-hidden /> : <VolumeX size={17} className="mt-0.5 shrink-0" aria-hidden />}
            <span className="leading-snug">
              <span className="block text-[14px] font-semibold">{profile.viewer.muted ? `Unmute @${profile.handle}` : `Mute @${profile.handle}`}</span>
              <span className="block text-[12.5px] text-ink-3">{profile.viewer.muted ? "Copying one of their trips will follow them again." : "Their trips leave your Following tab. Any star you gave stays."}</span>
            </span>
          </button>
        </div>
      ) : null}
    </div>
  );
}

export function ProfileView({ profile: initialProfile, posts, signedIn, viewerAirport, initialTab }: { profile: Profile; posts: FeedItem[]; signedIn: boolean; viewerAirport: string | null; initialTab: "trips" | "saved" }) {
  const still = useReducedMotion();
  const [profile, setProfile] = useState(initialProfile);
  useEffect(() => setProfile(initialProfile), [initialProfile]);
  const self = profile.viewer.self;
  const [tab, setTab] = useState<"trips" | "saved">(initialTab);
  const [saved, setSaved] = useState<FeedItem[] | null>(null);
  const [savedError, setSavedError] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [people, setPeople] = useState<"followers" | "following" | null>(null);
  const [copying, setCopying] = useState<ForkSource | null>(null);
  const [intent, clearIntent] = useCopyIntent(signedIn);
  useEffect(() => { if (intent) setCopying(intent); }, [intent]);

  const loadSaved = useCallback(() => {
    setSavedError(null);
    void savedPosts().then((r) => { if (r.ok) setSaved(r.data.items); else setSavedError(r.error); });
  }, []);
  useEffect(() => { if (self && tab === "saved" && saved == null) loadSaved(); }, [self, tab, saved, loadSaved]);

  const choose = (t: "trips" | "saved") => {
    setTab(t);
    const url = new URL(window.location.href);
    if (t === "saved") url.searchParams.set("tab", "saved"); else url.searchParams.delete("tab");
    window.history.replaceState(window.history.state, "", url.pathname + url.search);
  };

  const airport = airportByCode(profile.homeAirport);
  const list = tab === "saved" ? saved : posts;
  const s = profile.stats;

  return (
    <div className="min-h-dvh">
      <AppHeader signedIn={signedIn} tab={self ? "you" : null} />
      <main className="mx-auto max-w-[1080px] px-4 pb-16 desk:px-8" data-testid="profile" data-self={self}>
        <header className="grid gap-5 pb-6 pt-7 desk:grid-cols-[auto_minmax(0,1fr)_auto] desk:items-start desk:gap-8 desk:pb-10 desk:pt-12">
          <div className="flex items-start justify-between gap-4">
            <Avatar person={profile} size={88} className="ring-2 ring-surface shadow-card desk:size-[124px]! desk:text-[44px]!" />
            <div className="flex items-center gap-2 desk:hidden">
              {self ? <button type="button" onClick={() => setEditing(true)} className="inline-flex h-11 items-center gap-1.5 rounded-full border border-line-strong px-4 text-[14px] font-semibold hover:bg-sunken" data-testid="edit-profile"><PencilLine size={15} aria-hidden />Edit profile</button> : <OthersMenu profile={profile} onMuted={(m) => setProfile((p) => ({ ...p, viewer: { ...p.viewer, muted: m, following: m ? false : p.viewer.following } }))} />}
            </div>
          </div>

          <div className="min-w-0">
            <h1 className="flex flex-wrap items-center gap-x-2 font-display text-[42px] leading-[0.98] tracking-[-0.015em] desk:text-[60px]">
              <span className="min-w-0 break-words">{profile.name}</span>
              <Tick person={profile} size={22} className="translate-y-0.5" />
            </h1>
            <p className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[14px] text-ink-3">
              <span className="font-medium text-ink-2">@{profile.handle}</span>
              {profile.homeAirport ? <span className="inline-flex items-center gap-1"><Plane size={13} aria-hidden /><span>Flies from <Link href={fromHref(profile.homeAirport)} className="font-mono font-medium text-ink-2 underline decoration-line-strong underline-offset-2 hover:text-ink" title={`Trips from ${profile.homeAirport}`}>{profile.homeAirport}</Link>{airport ? `, ${airport.city}` : ""}</span></span> : null}
              {monthYear(profile.createdAt) ? <span>Joined {monthYear(profile.createdAt)}</span> : null}
              {profile.demo ? <span className="rounded-full bg-warn-soft px-2 py-0.5 text-[11px] font-bold uppercase tracking-wider text-warn">Demo account</span> : null}
            </p>
            {profile.bio ? <p className="mt-3 max-w-[56ch] whitespace-pre-line text-[15.5px] leading-relaxed text-ink">{profile.bio}</p> : self ? <button type="button" onClick={() => setEditing(true)} className="mt-1 inline-flex min-h-11 items-center text-[14px] font-medium text-ink-3 underline decoration-line-strong underline-offset-[3px] hover:text-ink">Add a line about how you travel</button> : null}
            {!self && profile.viewer.following ? <p className="mt-3 inline-flex items-center gap-1.5 rounded-full bg-sunken px-3 py-1.5 text-[12.5px] text-ink-2">You follow @{profile.handle} because you copied one of their trips.</p> : null}
            {!self && profile.viewer.muted ? <p className="mt-3 inline-flex items-center gap-1.5 rounded-full bg-sunken px-3 py-1.5 text-[12.5px] text-ink-2"><VolumeX size={13} aria-hidden />Muted. Their trips stay out of your Following tab.</p> : null}

            <div className="relative mt-5 max-w-[560px] overflow-hidden rounded-[20px] border border-line bg-surface px-4 py-3.5 shadow-card">
              <div className="grid grid-cols-3 divide-x divide-dashed divide-line">
                <Stat label="Trips" value={s.trips} />
                <Stat label="Stars" value={s.stars} title="A star comes from someone who copied one of these trips and locked their copy. Nobody can give one any other way." />
                <Stat label="Copied" value={s.copies} sub={s.bookedCopies > 0 ? `${count(s.bookedCopies)} booked` : null} />
              </div>
              <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 border-t border-dashed border-line pt-2.5 text-[13px]">
                <button type="button" onClick={() => setPeople("followers")} className="tap -my-1 inline-flex min-h-8 items-center rounded-md text-ink-2 hover:text-ink tnum"><b className="mr-1 font-semibold text-ink">{count(s.followers)}</b>{s.followers === 1 ? "follower" : "followers"}</button>
                <button type="button" onClick={() => setPeople("following")} className="tap -my-1 inline-flex min-h-8 items-center rounded-md text-ink-2 hover:text-ink tnum"><b className="mr-1 font-semibold text-ink">{count(s.following)}</b>following</button>
              </div>
            </div>
          </div>

          <div className="hidden items-center gap-2 desk:flex">
            {self ? <button type="button" onClick={() => setEditing(true)} className="inline-flex h-10 items-center gap-1.5 rounded-full border border-line-strong px-4 text-[14px] font-semibold hover:bg-sunken" data-testid="edit-profile-desk"><PencilLine size={15} aria-hidden />Edit profile</button> : <OthersMenu profile={profile} onMuted={(m) => setProfile((p) => ({ ...p, viewer: { ...p.viewer, muted: m, following: m ? false : p.viewer.following } }))} />}
          </div>
        </header>

        {self ? (
          <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
            <h2 className="sr-only">{tab === "saved" ? "Saved trips" : "Your trips"}</h2>
            <Segmented label="Your profile" idPrefix="pf-tab" controls="pf-panel" className="w-full max-w-[320px]" value={tab} onChange={choose} options={[{ id: "trips", label: "Trips" }, { id: "saved", label: "Saved" }]} />
            <nav aria-label="More about you" className="flex flex-wrap items-center gap-x-4 gap-y-0">
              <Link href="/wrapped" className="inline-flex min-h-11 items-center gap-1.5 text-[13.5px] font-semibold text-ink-2 hover:text-ink" data-testid="wrapped-link"><Sparkles size={14} aria-hidden />Your year in trips</Link>
              <Link href="/wallet" className="inline-flex min-h-11 items-center gap-1.5 text-[13.5px] font-semibold text-ink-2 hover:text-ink" data-testid="wallet-link"><Wallet size={14} aria-hidden />Wallet</Link>
              <Link href="/me" className="inline-flex min-h-11 items-center gap-1.5 text-[13.5px] font-semibold text-ink-2 hover:text-ink"><BookOpen size={14} aria-hidden />What Trip Studio remembers</Link>
            </nav>
          </div>
        ) : (
          <h2 className="eyebrow mb-4">{plural(s.trips, "trip")}</h2>
        )}

        <p className="sr-only" role="status">{list == null && !savedError ? "Loading trips" : list ? `${list.length} ${list.length === 1 ? "trip" : "trips"} shown` : ""}</p>
        <section id="pf-panel" {...(self ? { role: "tabpanel", "aria-labelledby": `pf-tab-${tab}` } : {})} data-testid="profile-posts" data-tab={tab}>
          {list == null && !savedError ? <div className="grid grid-cols-1 gap-5 sm:grid-cols-2 desk:grid-cols-3">{[0, 1, 2].map((i) => <PostCardSkeleton key={i} variant="grid" />)}</div> : null}
          {savedError && tab === "saved" ? <p className="rounded-[22px] border border-dashed border-line-strong p-8 text-center text-ink-2" role="alert">{savedError} <button type="button" onClick={loadSaved} className="font-semibold text-ink underline underline-offset-2">Try again</button></p> : null}
          {list && list.length === 0 ? (
            <div className="rounded-[26px] border border-dashed border-line-strong px-5 py-10 text-center desk:p-12">
              {tab === "saved" ? (
                <>
                  <span className="mx-auto mb-3 grid size-11 place-items-center rounded-full bg-sunken text-ink-2" aria-hidden><Bookmark size={18} /></span>
                  <p className="font-display text-[30px]">Nothing saved yet</p>
                  <p className="mx-auto mt-2 max-w-sm text-[14.5px] text-ink-2">Tap the bookmark on any trip in the timeline to keep it here for later.</p>
                  <Link href="/timeline" className="mt-5 inline-flex h-11 items-center rounded-full bg-ink px-5 text-[14px] font-semibold text-paper">Open the timeline</Link>
                </>
              ) : self ? (
                <>
                  <span className="mx-auto mb-3 grid size-11 place-items-center rounded-full bg-accent-soft text-accent-deep" aria-hidden><Send size={18} /></span>
                  <p className="font-display text-[30px]">Post your first trip</p>
                  <p className="mx-auto mt-2 max-w-[44ch] text-[14.5px] leading-relaxed text-ink-2">Open a locked trip&apos;s dossier and tap Post this trip. Most of it fills itself in. When someone copies it and locks their copy, you get a star.</p>
                  <Link href="/trips" className="mt-5 inline-flex h-11 items-center rounded-full bg-ink px-5 text-[14px] font-semibold text-paper">Your trips</Link>
                </>
              ) : (
                <>
                  <p className="font-display text-[30px]">No trips posted yet</p>
                  <p className="mx-auto mt-2 max-w-sm text-[14.5px] text-ink-2">When @{profile.handle} posts a trip, it shows up here.</p>
                </>
              )}
            </div>
          ) : null}
          {list && list.length > 0 ? (
            <ul className="grid grid-cols-1 gap-5 sm:grid-cols-2 desk:grid-cols-3">
              {list.map((item, i) => (
                <motion.li key={item.id} initial={{ opacity: 0, y: 14 }} animate={{ opacity: 1, y: 0 }} transition={still ? { duration: 0 } : { duration: 0.3, ease: [0.22, 1, 0.36, 1], delay: Math.min(i, 6) * 0.05 }}>
                  <PostCard item={item} variant="grid" showAuthor={tab === "saved"} onCopy={(it) => setCopying(forkSourceOf(it))} className={cn("h-full")} />
                </motion.li>
              ))}
            </ul>
          ) : null}
        </section>
      </main>

      <PeopleSheet handle={profile.handle} which={people} onClose={() => setPeople(null)} />
      {self ? <EditProfileSheet open={editing} onClose={() => setEditing(false)} profile={profile} onSaved={(card) => setProfile((p) => ({ ...p, ...card }))} /> : null}
      <CopySheet open={copying != null} source={copying} onClose={() => { setCopying(null); clearIntent(); }} signedIn={signedIn} viewerAirport={viewerAirport} />
    </div>
  );
}
