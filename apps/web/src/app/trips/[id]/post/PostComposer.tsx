"use client";

import type { FeedItem, Moment, PostDetail, PostDraft, PostMedia, PostPatch, SpendLine } from "@trip/protocol";
import { ArrowLeft, Check, CircleDollarSign, CloudOff, ExternalLink, Home, Plus, Send, Share2, Trash2, X, Zap } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ShareKitSheet } from "@/components/share-kit";
import { Stamp } from "@/components/social/Bits";
import { BookEntry } from "@/components/social/BookEntry";
import { MediaEditor } from "@/components/social/MediaEditor";
import { Panel } from "@/components/social/Panel";
import { PostCard } from "@/components/social/PostCard";
import { Button } from "@/components/ui/Button";
import { Logo } from "@/components/ui/Logo";
import { useToast } from "@/components/ui/Toast";
import { cn } from "@/lib/cn";
import { dayColor, isoDay, plural, shortDate } from "@/lib/format";
import { deletePost, patchPost, publishPost, startPost, unpublishPost } from "@/lib/social/api";
import { VERIFIED } from "@/lib/social/format";

type Fields = { caption: string; moments: Moment[]; changeNotes: string; spend: { label: string; amount: string }[]; publishWhen: "home" | "now"; earns: boolean };
type SaveState = "idle" | "saving" | "saved" | "error";
type Load = { kind: "loading" } | { kind: "ready" } | { kind: "error"; message: string; code: string | null; status: number };

const fieldsOf = (d: PostDraft): Fields => ({
  caption: d.caption, moments: d.moments, changeNotes: d.changeNotes,
  spend: d.spend.map((l) => ({ label: l.label, amount: String(l.amount) })), publishWhen: d.publishWhen, earns: d.earns,
});

/** Only what the server will accept: moments need a title, spend lines a label and a number. */
function patchFor(f: Fields, keys: Iterable<keyof Fields>): PostPatch {
  const p: PostPatch = {};
  for (const k of keys) {
    if (k === "caption") p.caption = f.caption;
    if (k === "changeNotes") p.changeNotes = f.changeNotes;
    if (k === "publishWhen") p.publishWhen = f.publishWhen;
    if (k === "earns") p.earns = f.earns;
    if (k === "moments") p.moments = f.moments.filter((m) => m.title.trim()).map((m) => ({ ...m, title: m.title.trim().slice(0, 120), note: m.note.trim().slice(0, 400) }));
    if (k === "spend") p.spend = f.spend.map((l) => ({ label: l.label.trim().slice(0, 60), amount: Number(l.amount.replace(/[^\d.]/g, "")) })).filter((l): l is SpendLine => l.label.length > 0 && Number.isFinite(l.amount) && l.amount >= 0);
  }
  return p;
}

function Section({ title, hint, children, id }: { title: string; hint?: ReactNode; children: ReactNode; id: string }) {
  return (
    <section aria-labelledby={`${id}-h`} className="rounded-[22px] border border-line bg-surface p-4 shadow-card desk:p-5">
      <div className="mb-3 flex items-baseline justify-between gap-3">
        <h2 id={`${id}-h`} className="text-[15.5px] font-semibold">{title}</h2>
        {hint ? <span className="text-right text-[12.5px] text-ink-3">{hint}</span> : null}
      </div>
      {children}
    </section>
  );
}

const area = "w-full resize-none rounded-2xl border border-line-strong bg-paper/60 px-3.5 py-3 text-[15px] leading-relaxed outline-none focus:border-ink";

function AutoText({ value, onChange, rows = 3, max, placeholder, label, className }: { value: string; onChange: (v: string) => void; rows?: number; max: number; placeholder?: string; label: string; className?: string }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { const el = ref.current; if (el) { el.style.height = "auto"; el.style.height = `${Math.min(el.scrollHeight, 420)}px`; } }, [value]);
  return <textarea ref={ref} value={value} onChange={(e) => onChange(e.target.value.slice(0, max))} rows={rows} placeholder={placeholder} aria-label={label} className={cn(area, className)} />;
}

function SaveBadge({ state, onRetry }: { state: SaveState; onRetry: () => void }) {
  // "Saving" is shown, not announced: it flips on every pause in typing. "Saved" and errors are the ones worth hearing.
  if (state === "saving") return <span className="inline-flex items-center gap-1.5 text-[12.5px] text-ink-3"><span className="size-1.5 animate-pulse rounded-full bg-ink-3" aria-hidden />Saving</span>;
  if (state === "error") return <button type="button" onClick={onRetry} className="inline-flex items-center gap-1.5 text-[12.5px] font-semibold text-bad" role="alert"><CloudOff size={13} aria-hidden />Not saved · retry</button>;
  if (state === "saved") return <span className="inline-flex items-center gap-1 text-[12.5px] text-ink-3" role="status"><Check size={13} aria-hidden />Saved</span>;
  return <span className="text-[12.5px] text-ink-3">Saves as you go</span>;
}

/**
 * Post a trip. The draft arrives filled in from the locked plan and the debrief, so most people only read it and
 * tap Publish. Everything saves as it is typed; the preview is exactly the card the timeline will show.
 */
export function PostComposer({ tripId, fixture }: { tripId: string; fixture?: PostDraft }) {
  const router = useRouter();
  const toast = useToast();
  const [load, setLoad] = useState<Load>({ kind: "loading" });
  const [draft, setDraft] = useState<PostDraft | null>(null);
  const [fields, setFields] = useState<Fields | null>(null);
  const [media, setMedia] = useState<PostMedia[]>([]);
  const [save, setSave] = useState<SaveState>("idle");
  const [busy, setBusy] = useState<"publish" | "unpublish" | "delete" | null>(null);
  const [done, setDone] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [spendOpen, setSpendOpen] = useState(false);
  const title = useRef<HTMLHeadingElement>(null);

  const fieldsRef = useRef<Fields | null>(null);
  fieldsRef.current = fields;
  const dirty = useRef(new Set<keyof Fields>());
  const extra = useRef<PostPatch>({});
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const saving = useRef<Promise<boolean> | null>(null);
  const postId = draft?.id ?? null;

  const open = useCallback(async () => {
    setLoad({ kind: "loading" });
    const res = fixture ? { ok: true as const, data: fixture } : await startPost(tripId);
    if (!res.ok) {
      if (res.status === 401) { router.replace(`/login?next=${encodeURIComponent(`/trips/${tripId}/post`)}`); return; }
      setLoad({ kind: "error", message: res.error, code: res.code, status: res.status });
      return;
    }
    setDraft(res.data);
    setFields(fieldsOf(res.data));
    setMedia(res.data.media);
    setSpendOpen(res.data.spend.length > 0);
    setLoad({ kind: "ready" });
  }, [tripId, router, fixture]);
  useEffect(() => { void open(); }, [open]);

  /** Sends what changed since the last save. Server data that is not being typed (status, summary, media) is taken from the answer. */
  const flush = useCallback(async (): Promise<boolean> => {
    if (timer.current) { clearTimeout(timer.current); timer.current = null; }
    if (saving.current) await saving.current;
    const f = fieldsRef.current;
    if (!postId || !f || (dirty.current.size === 0 && Object.keys(extra.current).length === 0)) return true;
    if (fixture) { dirty.current.clear(); extra.current = {}; setSave("saved"); return true; }
    const keys = [...dirty.current];
    const body: PostPatch = { ...patchFor(f, keys), ...extra.current };
    dirty.current.clear();
    extra.current = {};
    setSave("saving");
    const run = (async () => {
      const res = await patchPost(postId, body);
      if (!res.ok) {
        for (const k of keys) dirty.current.add(k);
        extra.current = { ...body, ...extra.current };
        for (const k of keys) delete (extra.current as Record<string, unknown>)[k];
        setSave("error");
        return false;
      }
      setDraft((d) => (d ? { ...d, status: res.data.status, summary: res.data.summary, verified: res.data.verified, visibleFrom: res.data.visibleFrom, shareToken: res.data.shareToken } : res.data));
      setSave(dirty.current.size > 0 ? "saving" : "saved");
      return true;
    })();
    saving.current = run;
    const ok = await run;
    saving.current = null;
    return ok;
  }, [postId, fixture]);

  const schedule = useCallback((ms = 900) => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => void flush(), ms);
    setSave((s) => (s === "error" ? s : "saving"));
  }, [flush]);

  const edit = useCallback(<K extends keyof Fields>(key: K, value: Fields[K], ms?: number) => {
    setFields((f) => (f ? { ...f, [key]: value } : f));
    dirty.current.add(key);
    schedule(ms);
  }, [schedule]);

  // Leaving the tab: send what is waiting.
  useEffect(() => {
    const away = () => { if (document.visibilityState === "hidden") void flush(); };
    document.addEventListener("visibilitychange", away);
    return () => { document.removeEventListener("visibilitychange", away); if (timer.current) { clearTimeout(timer.current); void flush(); } };
  }, [flush]);

  const onOrder = useCallback((ids: string[]) => { extra.current = { ...extra.current, mediaOrder: ids }; schedule(400); }, [schedule]);
  const onAlt = useCallback((id: string, alt: string) => {
    extra.current = { ...extra.current, mediaAlt: { ...(extra.current.mediaAlt ?? {}), [id]: alt } };
    setMedia((m) => m.map((x) => (x.id === id ? { ...x, alt } : x)));
    schedule(300);
  }, [schedule]);

  const publish = async () => {
    if (!postId) return;
    setBusy("publish");
    const saved = await flush();
    if (!saved) { setBusy(null); toast.error("Your last changes did not save. Try again."); return; }
    const res = fixture ? { ok: true as const, data: { ...draft!, status: "published" as const, visibleFrom: new Date().toISOString() } } : await publishPost(postId);
    setBusy(null);
    if (!res.ok) { toast.error(res.error); return; }
    setDraft(res.data);
    setDone(true);
  };
  const unpublish = async () => {
    if (!postId) return;
    setBusy("unpublish");
    const res = await unpublishPost(postId);
    setBusy(null);
    if (!res.ok) { toast.error(res.error); return; }
    setDraft(res.data);
    toast.ok("Unpublished. It is a draft again, and only you can see it.");
  };
  const remove = async () => {
    if (!postId) return;
    setBusy("delete");
    const res = await deletePost(postId);
    setBusy(null);
    if (!res.ok) { toast.error(res.error); return; }
    toast.ok("Post deleted. The trip itself is untouched.");
    router.push(`/trips/${tripId}/dossier`);
  };

  const preview = useMemo((): FeedItem | null => {
    if (!draft || !fields) return null;
    return {
      id: draft.id, shareToken: draft.shareToken ?? "", author: draft.author, caption: fields.caption, moments: fields.moments, verified: draft.verified,
      summary: draft.summary, media, stats: { copies: 0, bookedCopies: 0, saves: 0, views: 0, questions: 0 },
      visibleFrom: draft.visibleFrom ?? new Date().toISOString(), earns: fields.earns, demo: false, viewer: { saved: false, self: true, copied: false }, reason: null,
    };
  }, [draft, fields, media]);
  const detail = useMemo((): PostDetail | null => (preview && draft && fields ? { ...preview, status: draft.status, changeNotes: fields.changeNotes, spend: patchFor(fields, ["spend"]).spend ?? [], lineage: null } : null), [preview, draft, fields]);

  if (load.kind !== "ready" || !draft || !fields || !preview) {
    return (
      <div className="min-h-dvh">
        <header className="border-b border-line"><div className="mx-auto flex max-w-[1180px] items-center justify-between px-4 py-3 desk:px-8"><Logo /><Link href={`/trips/${tripId}/dossier`} className="inline-flex h-11 items-center gap-1.5 rounded-full px-3 text-[13.5px] font-semibold text-ink-2 hover:bg-sunken desk:h-9"><ArrowLeft size={15} aria-hidden />Dossier</Link></div></header>
        {load.kind === "loading" ? (
          <main className="mx-auto grid max-w-[1180px] gap-6 px-4 py-8 desk:grid-cols-[minmax(0,1fr)_400px] desk:px-8" role="status" aria-label="Getting your post ready">
            <div className="space-y-4"><div className="skeleton h-10 w-72 rounded-xl" /><div className="skeleton h-40 rounded-[22px]" /><div className="skeleton h-56 rounded-[22px]" /></div>
            <div className="skeleton hidden h-[520px] rounded-[24px] desk:block" />
          </main>
        ) : load.kind === "error" ? (
          <main className="mx-auto grid max-w-[480px] place-items-center px-6 py-20 text-center" role="alert" data-testid="composer-error">
            <h1 className="font-display text-[36px] leading-[1.05]">{load.code === "guest" ? "Posting needs an account" : load.status === 409 || load.code === "not_locked" ? "Lock the trip first" : "The post did not open"}</h1>
            <p className="mt-2 text-[15px] text-ink-2">{load.message}</p>
            <div className="mt-5 flex flex-wrap justify-center gap-2">
              {load.code === "guest" ? <Link href={`/login?next=${encodeURIComponent(`/trips/${tripId}/post`)}`} className="inline-flex h-11 items-center rounded-full bg-accent px-5 text-[14px] font-semibold text-accent-ink">Create an account</Link> : <Button variant="solid" className="max-desk:h-11" onClick={() => void open()}>Try again</Button>}
              <Link href={`/trips/${tripId}`} className="inline-flex h-11 items-center rounded-full border border-line-strong px-5 text-[14px] font-semibold desk:h-10">Back to the trip</Link>
            </div>
          </main>
        ) : null}
      </div>
    );
  }

  const live = draft.status === "published";
  const end = draft.summary.end;
  const homeAlready = !end || end < isoDay(new Date());
  const scheduled = live && draft.visibleFrom != null && new Date(draft.visibleFrom).getTime() > Date.now();
  const days = draft.summary.days;

  return (
    <div className="min-h-dvh" data-testid="composer" data-status={draft.status}>
      <header className="sticky top-0 z-30 border-b border-line bg-paper/90 backdrop-blur-md">
        <div className="mx-auto flex h-14 max-w-[1180px] items-center justify-between gap-3 px-3 desk:px-8">
          <Link href={`/trips/${tripId}/dossier`} className="inline-flex h-11 items-center gap-1.5 rounded-full px-3 text-[13.5px] font-semibold text-ink-2 hover:bg-sunken hover:text-ink"><ArrowLeft size={15} aria-hidden />Dossier</Link>
          <SaveBadge state={save} onRetry={() => void flush()} />
        </div>
      </header>

      <main className="mx-auto grid max-w-[1180px] gap-6 px-4 pb-32 pt-6 desk:grid-cols-[minmax(0,1fr)_400px] desk:gap-10 desk:px-8 desk:pt-10">
        <div className="min-w-0 space-y-4">
          <div className="pb-1">
            <p className="eyebrow mb-2">{live ? (scheduled ? "Scheduled" : "Published") : "Post your trip"}</p>
            <h1 ref={title} tabIndex={-1} className="font-display text-[44px] leading-[0.98] tracking-[-0.02em] outline-none desk:text-[60px]">{live ? "Your trip is up" : <>Show people how it <span className="italic">went</span></>}</h1>
            <p className="mt-2.5 max-w-[52ch] text-[15px] leading-relaxed text-ink-2">
              {live ? "Changes you make here show on the post as you type." : "We filled this in from your plan and what you said after the trip. Add a few photos if you like, then publish. Booking codes, names and prices paid are never shown."}
            </p>
          </div>

          {/* phones: the card first, so "is this right?" is answered before any editing */}
          <div className="desk:hidden">
            <p className="eyebrow mb-2">On the timeline</p>
            <div inert className="select-none"><PostCard item={preview} /></div>
          </div>

          <Section id="media" title="Photos and clips" hint={media.length > 0 ? `${media.length} of 20` : "Optional"}>
            <MediaEditor postId={draft.id} media={media} onMedia={(f) => setMedia(f)} onOrder={onOrder} onAlt={onAlt} />
          </Section>

          <Section id="caption" title="In your words" hint={<span className="tnum">{fields.caption.length}/2200</span>}>
            <AutoText value={fields.caption} onChange={(v) => edit("caption", v)} max={2200} rows={4} label="Caption" placeholder="What was it like? What would you tell a friend going next month?" />
          </Section>

          <Section id="moments" title="Moments" hint={`${fields.moments.length} of 3`}>
            <ol className="space-y-2.5">
              {fields.moments.map((m, i) => (
                <li key={i} className="rounded-2xl border border-line bg-paper/60 p-3">
                  <div className="flex items-start gap-2">
                    <span className="mt-2.5 w-5 shrink-0 font-mono text-[11.5px] text-ink-3 tnum" aria-hidden>{String(i + 1).padStart(2, "0")}</span>
                    <div className="min-w-0 flex-1 space-y-2">
                      <input value={m.title} onChange={(e) => edit("moments", fields.moments.map((x, j) => (j === i ? { ...x, title: e.target.value.slice(0, 120) } : x)))} placeholder="Tram 28 at eight in the morning" aria-label={`Moment ${i + 1}`} className="h-11 w-full rounded-xl border border-line-strong bg-surface px-3 font-display text-[19px] outline-none focus:border-ink" />
                      <AutoText value={m.note} onChange={(v) => edit("moments", fields.moments.map((x, j) => (j === i ? { ...x, note: v } : x)))} max={400} rows={2} label={`Moment ${i + 1}, a line about it`} placeholder="A line about it (optional)" className="!rounded-xl !bg-surface !py-2 !text-[14px]" />
                      {days.length > 0 ? (
                        <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label={`Which day was moment ${i + 1}`}>
                          {days.slice(0, 14).map((d) => (
                            <button key={d.index} type="button" role="radio" aria-checked={m.dayIndex === d.index} title={d.title} onClick={() => edit("moments", fields.moments.map((x, j) => (j === i ? { ...x, dayIndex: x.dayIndex === d.index ? null : d.index } : x)))} className={cn("tap inline-flex h-7 items-center gap-1 rounded-full border px-2 text-[12px] font-semibold", m.dayIndex === d.index ? "border-ink bg-ink text-paper" : "border-line-strong text-ink-2 hover:border-ink")}>
                              <span className="size-1.5 rounded-full" style={{ background: dayColor(d.index) }} aria-hidden />Day {d.index + 1}{d.title ? <span className={cn("max-w-[12ch] truncate font-medium", m.dayIndex === d.index ? "text-paper" : "text-ink-2")}>· {d.title}</span> : null}
                            </button>
                          ))}
                        </div>
                      ) : null}
                    </div>
                    <button type="button" onClick={() => edit("moments", fields.moments.filter((_, j) => j !== i), 300)} aria-label={`Remove moment ${i + 1}`} className="tap grid size-9 shrink-0 place-items-center rounded-full text-ink-3 hover:bg-sunken hover:text-ink"><X size={15} /></button>
                  </div>
                </li>
              ))}
            </ol>
            {fields.moments.length < 3 ? <Button variant="outline" size="sm" icon={<Plus size={14} />} className={cn("max-desk:h-11", fields.moments.length > 0 && "mt-2.5")} onClick={() => setFields((f) => (f ? { ...f, moments: [...f.moments, { title: "", dayIndex: null, note: "" }] } : f))}>Add a moment</Button> : null}
          </Section>

          <Section id="change" title="What you'd change" hint="Readers love this part">
            <AutoText value={fields.changeNotes} onChange={(v) => edit("changeNotes", v)} max={1000} rows={3} label="What you would change" placeholder="One more night in Porto. Skip Sintra on a Saturday." />
          </Section>

          <Section id="spend" title="What you spent" hint="Optional">
            {!spendOpen ? (
              <div className="flex flex-wrap items-center justify-between gap-3">
                <p className="max-w-[44ch] text-[13.5px] leading-snug text-ink-2">Add what you spent beyond the bookings (food, transport, tickets), and your post shows planned against spent.</p>
                <Button variant="outline" size="sm" icon={<Plus size={14} />} className="max-desk:h-11" onClick={() => { setSpendOpen(true); setFields((f) => (f ? { ...f, spend: [{ label: "", amount: "" }] } : f)); }}>Add spending</Button>
              </div>
            ) : (
              <div>
                <ul className="space-y-2">
                  {fields.spend.map((l, i) => (
                    <li key={i} className="flex items-center gap-2">
                      <input value={l.label} onChange={(e) => edit("spend", fields.spend.map((x, j) => (j === i ? { ...x, label: e.target.value.slice(0, 60) } : x)))} placeholder="Food and drink" aria-label={`Spending ${i + 1}: what for`} className="h-11 min-w-0 flex-1 rounded-xl border border-line-strong bg-paper/60 px-3 text-[14.5px] outline-none focus:border-ink" />
                      <span className="flex h-11 w-[120px] shrink-0 items-center rounded-xl border border-line-strong bg-paper/60 px-3 focus-within:border-ink">
                        <span className="text-[13px] text-ink-3" aria-hidden>{draft.summary.cost.currency}</span>
                        <input value={l.amount} onChange={(e) => edit("spend", fields.spend.map((x, j) => (j === i ? { ...x, amount: e.target.value.replace(/[^\d.]/g, "").slice(0, 9) } : x)))} inputMode="decimal" placeholder="0" aria-label={`Spending ${i + 1}: amount in ${draft.summary.cost.currency}`} className="min-w-0 flex-1 bg-transparent text-right text-[14.5px] outline-none tnum" />
                      </span>
                      <button type="button" onClick={() => edit("spend", fields.spend.filter((_, j) => j !== i), 300)} aria-label={`Remove spending ${i + 1}`} className="tap grid size-9 shrink-0 place-items-center rounded-full text-ink-3 hover:bg-sunken hover:text-ink"><X size={15} /></button>
                    </li>
                  ))}
                </ul>
                <div className="mt-2.5 flex items-center justify-between gap-3">
                  {fields.spend.length < 12 ? <Button variant="quiet" size="sm" icon={<Plus size={14} />} className="max-desk:h-11" onClick={() => setFields((f) => (f ? { ...f, spend: [...f.spend, { label: "", amount: "" }] } : f))}>Another line</Button> : <span />}
                  {draft.summary.cost.spentPerPerson != null && draft.summary.cost.spentComplete === true ? <span className="text-[12.5px] text-ink-3 tnum">Shows as {new Intl.NumberFormat("en-US", { style: "currency", currency: draft.summary.cost.currency, maximumFractionDigits: 0 }).format(draft.summary.cost.spentPerPerson)} per person</span> : null}
                </div>
              </div>
            )}
          </Section>

          <Section id="when" title="When it shows up">
            <div className="grid gap-2 min-[520px]:grid-cols-2" role="radiogroup" aria-label="When it shows up">
              {([
                { id: "home" as const, icon: Home, title: "When I'm home", note: homeAlready ? "You are home, so it goes up when you publish." : `From ${shortDate(end)}. Nobody can tell you are away.` },
                { id: "now" as const, icon: Zap, title: "Now", note: homeAlready ? "Same as above: the trip is over." : "As soon as you publish, while you are still traveling." },
              ]).map((o) => (
                <button key={o.id} type="button" role="radio" aria-checked={fields.publishWhen === o.id} onClick={() => edit("publishWhen", o.id, 200)} className={cn("flex items-start gap-3 rounded-2xl border p-3.5 text-left transition-colors", fields.publishWhen === o.id ? "border-ink bg-sunken" : "border-line-strong hover:border-ink")}>
                  <span className={cn("grid size-8 shrink-0 place-items-center rounded-full", fields.publishWhen === o.id ? "bg-ink text-paper" : "bg-sunken text-ink-2")} aria-hidden><o.icon size={15} /></span>
                  <span className="leading-snug"><span className="block text-[14.5px] font-semibold">{o.title}{o.id === "home" ? <span className="ml-1.5 text-[11.5px] font-medium text-ink-3">Default</span> : null}</span><span className="mt-0.5 block text-[12.5px] text-ink-3">{o.note}</span></span>
                </button>
              ))}
            </div>
          </Section>

          <Section id="earns" title="Travel credit">
            <button type="button" role="switch" aria-checked={fields.earns} onClick={() => edit("earns", !fields.earns, 200)} className="flex w-full items-start gap-3 text-left" data-testid="earns-switch">
              <span className={cn("relative mt-0.5 h-7 w-12 shrink-0 rounded-full transition-colors duration-150", fields.earns ? "bg-ok" : "bg-line-strong")} aria-hidden>
                <span className={cn("absolute top-0.5 size-6 rounded-full bg-white shadow-[0_1px_3px_rgb(0_0_0/0.3)] transition-transform duration-150", fields.earns ? "translate-x-[22px]" : "translate-x-0.5")} />
              </span>
              <span className="leading-snug">
                <span className="block text-[14.5px] font-semibold">Earn travel credit when people book a copy of this trip</span>
                <span className="mt-0.5 block text-[12.5px] text-ink-3">{fields.earns ? <>Your post then says <b className="inline-flex items-center gap-1 font-semibold text-info"><CircleDollarSign size={12} aria-hidden />Earns from bookings</b>, so readers know. It never changes how your trip is ranked.</> : "No label, and no credit for you. Copies still give you stars."}</span>
              </span>
            </button>
          </Section>

          {live && draft.shareToken ? <BookEntry shareToken={draft.shareToken} /> : null}
          {live || draft.status === "hidden" ? (
            <section className="flex flex-wrap items-center justify-between gap-3 rounded-[22px] border border-dashed border-line-strong px-4 py-3.5">
              <p className="text-[13.5px] text-ink-2">Take it off the timeline for now. Copies people already made stay theirs.</p>
              <Button variant="outline" size="sm" className="max-desk:h-11" disabled={busy != null} onClick={() => void unpublish()}>{busy === "unpublish" ? "Unpublishing…" : "Unpublish"}</Button>
            </section>
          ) : null}
          <div className="pt-2">
            <button type="button" onClick={() => setConfirmDelete(true)} className="inline-flex min-h-11 items-center gap-1.5 rounded-full px-2 text-[13.5px] font-semibold text-bad hover:underline" data-testid="delete-post"><Trash2 size={14} aria-hidden />Delete this post</button>
          </div>
        </div>

        <aside className="hidden desk:block" aria-label="Preview">
          <div className="sticky top-20 space-y-3">
            <p className="eyebrow">On the timeline</p>
            <div inert className="select-none"><PostCard item={preview} /></div>
            <p className="text-[12.5px] leading-snug text-ink-3">{VERIFIED[draft.verified].note}</p>
          </div>
        </aside>
      </main>

      {/* the one button most people need */}
      <div className="fixed inset-x-0 bottom-0 z-40 border-t border-line bg-surface/95 px-4 pb-[calc(env(safe-area-inset-bottom)+12px)] pt-3 backdrop-blur-md" role="region" aria-label="Publish">
        <div className="mx-auto flex max-w-[1180px] items-center gap-3 desk:px-4">
          <div className="min-w-0 flex-1 leading-tight">
            <p className="truncate text-[14px] font-semibold">{live ? (scheduled ? `Scheduled for ${shortDate(draft.visibleFrom)}` : "Live on the timeline") : "Ready when you are"}</p>
            <p className="truncate text-[12.5px] text-ink-3">{live ? "Edits save straight to the post" : fields.publishWhen === "home" && !homeAlready ? `Shows from ${shortDate(end)}, after you are home` : "Shows on the timeline as soon as you publish"}</p>
          </div>
          {live && draft.shareToken ? (
            <>
              <Button variant="outline" icon={<Share2 size={15} />} className="max-desk:h-11" onClick={() => setSharing(true)}>Share</Button>
              <Link href={`/share/${encodeURIComponent(draft.shareToken)}`} className="inline-flex h-11 shrink-0 items-center gap-1.5 rounded-full bg-ink px-5 text-[14.5px] font-semibold text-paper desk:h-10"><ExternalLink size={15} aria-hidden />View</Link>
            </>
          ) : (
            <Button variant="primary" size="lg" icon={<Send size={16} />} disabled={busy != null} onClick={() => void publish()} data-testid="publish">{busy === "publish" ? "Publishing…" : "Publish"}</Button>
          )}
        </div>
      </div>

      <Panel open={done} onClose={() => { setDone(false); /* Publish is gone by now, so focus has nowhere to return to */ requestAnimationFrame(() => title.current?.focus({ preventScroll: true })); }} title={scheduled ? "Scheduled" : "It's up"} eyebrow="Published" testId="published">
        <div className="pb-3 pt-1 text-center">
          <div className="my-4 flex justify-center"><Stamp level={draft.verified} size="lg" /></div>
          <p className="mx-auto max-w-[40ch] text-[15px] leading-relaxed text-ink-2">
            {scheduled ? `It shows on the timeline from ${shortDate(draft.visibleFrom)}. Until then only you can see it.` : "It is on the timeline now. When someone copies it and locks their copy, you get a star and a notification."}
          </p>
          <div className="mt-5 flex flex-wrap justify-center gap-2">
            {draft.shareToken ? <Link href={`/share/${encodeURIComponent(draft.shareToken)}`} className="inline-flex h-11 items-center gap-1.5 rounded-full bg-ink px-5 text-[14.5px] font-semibold text-paper">See your post</Link> : null}
            <Button variant="primary" icon={<Share2 size={15} />} className="h-11" onClick={() => { setDone(false); setSharing(true); }}>Share it</Button>
          </div>
          {draft.shareToken ? <div className="mt-2 flex justify-center"><BookEntry shareToken={draft.shareToken} compact /></div> : null}
          <p className="mt-3 text-[12.5px] text-ink-3">{media.length > 0 ? `${plural(media.length, "photo or clip", "photos and clips")} · ` : ""}{fields.earns ? "Earns from bookings" : "No travel credit"}</p>
        </div>
      </Panel>

      <Panel open={confirmDelete} onClose={() => setConfirmDelete(false)} title="Delete this post?" testId="delete-confirm"
        footer={<div className="flex gap-2"><Button variant="outline" size="lg" className="flex-1" onClick={() => setConfirmDelete(false)}>Keep it</Button><Button variant="danger" size="lg" className="flex-1 !border-bad" disabled={busy != null} onClick={() => void remove()}>{busy === "delete" ? "Deleting…" : "Delete"}</Button></div>}
      >
        <p className="pb-2 text-[15px] leading-relaxed text-ink-2">The post, its photos and its questions go. Your trip stays exactly as it is, and copies people already made stay theirs.</p>
      </Panel>

      {detail ? <ShareKitSheet open={sharing} onClose={() => setSharing(false)} post={detail} /> : null}
    </div>
  );
}
