"use client";

import type { PostMedia } from "@trip/protocol";
import { ChevronLeft, ChevronRight, ImagePlus, Link2, Play, Trash2, X } from "lucide-react";
import { Reorder } from "motion/react";
import { useCallback, useEffect, useRef, useState, type DragEvent } from "react";
import { cn } from "@/lib/cn";
import { prepareUpload } from "@/lib/media/reencode";
import { addEmbed, deleteMedia, uploadMedia } from "@/lib/social/api";
import { PROVIDER } from "@/lib/social/format";
import { Button } from "../ui/Button";
import { useToast } from "../ui/Toast";

const MAX = 20;

interface Upload { key: string; name: string; preview: string | null; video: boolean; progress: number; error: string | null }

function Thumb({ m, selected, onSelect, index, count, onMove }: { m: PostMedia; selected: boolean; onSelect: () => void; index: number; count: number; onMove: (d: -1 | 1) => void }) {
  return (
    <div className={cn("group relative size-[104px] shrink-0 overflow-hidden rounded-2xl bg-sunken ring-offset-2 ring-offset-surface transition-shadow desk:size-[112px]", selected && "ring-2 ring-ink")}>
      <button type="button" onClick={onSelect} className="absolute inset-0 z-[1] cursor-grab active:cursor-grabbing" aria-pressed={selected} aria-label={`${m.kind === "embed" ? `${PROVIDER[m.provider ?? "link"]} post` : m.kind === "video" ? "Clip" : "Photo"} ${index + 1} of ${count}${m.alt ? `: ${m.alt}` : ", no description yet"}. Select to describe or remove it; drag to reorder.`} />
      {m.kind === "image" && m.src ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={m.src} alt="" draggable={false} className="size-full object-cover" />
      ) : m.kind === "video" && m.src ? (
        <video src={m.src} muted playsInline preload="metadata" className="size-full object-cover" />
      ) : (
        <div className="grid size-full place-items-center bg-gradient-to-br from-ink-2 to-ink p-2 text-center text-[11px] font-semibold text-paper">{PROVIDER[m.provider ?? "link"]}</div>
      )}
      {m.kind !== "image" ? <span className="pointer-events-none absolute left-1.5 top-1.5 grid size-6 place-items-center rounded-full bg-black/55 text-white"><Play size={11} fill="currentColor" aria-hidden /></span> : null}
      {index === 0 ? <span className="pointer-events-none absolute bottom-1.5 left-1.5 rounded-full bg-black/60 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-white">Cover</span> : null}
      {!m.alt && m.kind !== "embed" ? <span className="pointer-events-none absolute right-1.5 top-1.5 rounded-full bg-warn-soft px-1.5 py-0.5 text-[10px] font-bold text-warn">ALT</span> : null}
      {selected ? (
        <div className="absolute inset-x-1 bottom-1 z-[2] flex justify-between">
          <button type="button" onClick={() => onMove(-1)} disabled={index === 0} aria-label="Move earlier" className="grid size-8 place-items-center rounded-full bg-surface/95 text-ink shadow-card disabled:opacity-0"><ChevronLeft size={15} /></button>
          <button type="button" onClick={() => onMove(1)} disabled={index === count - 1} aria-label="Move later" className="grid size-8 place-items-center rounded-full bg-surface/95 text-ink shadow-card disabled:opacity-0"><ChevronRight size={15} /></button>
        </div>
      ) : null}
    </div>
  );
}

/**
 * Photos, short clips and pasted posts. Drop files anywhere on the box or pick them; each photo is redrawn in the
 * browser first (no location data leaves the phone) and uploads with its own progress. Drag to reorder: the first
 * one is the cover. Select one to describe it or remove it.
 */
export function MediaEditor({ postId, media, onMedia, onOrder, onAlt }: {
  postId: string; media: PostMedia[]; onMedia: (next: (prev: PostMedia[]) => PostMedia[]) => void; onOrder: (ids: string[]) => void; onAlt: (id: string, alt: string) => void;
}) {
  const toast = useToast();
  const [uploads, setUploads] = useState<Upload[]>([]);
  const [over, setOver] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [link, setLink] = useState("");
  const [linking, setLinking] = useState(false);
  const [linkError, setLinkError] = useState<string | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  const previews = useRef<string[]>([]);
  useEffect(() => () => { for (const u of previews.current) URL.revokeObjectURL(u); }, []);

  const add = useCallback(async (files: File[]) => {
    const room = MAX - media.length - uploads.length;
    const list = files.filter((f) => f.type.startsWith("image/") || f.type.startsWith("video/")).slice(0, Math.max(0, room));
    if (files.length > list.length) toast.error(room <= 0 ? `A post holds up to ${MAX} photos and clips.` : "Only photos and short clips can be added.");
    await Promise.all(list.map(async (raw) => {
      const key = `${raw.name}-${raw.size}-${Math.random().toString(36).slice(2, 7)}`;
      const video = raw.type.startsWith("video/");
      const preview = URL.createObjectURL(raw);
      previews.current.push(preview);
      setUploads((u) => [...u, { key, name: raw.name, preview, video, progress: 0, error: null }]);
      const file = await prepareUpload(raw).catch(() => raw);
      const res = await uploadMedia(postId, file, file.name || raw.name, { onProgress: (p) => setUploads((u) => u.map((x) => (x.key === key ? { ...x, progress: p } : x))) });
      if (res.ok) {
        onMedia((m) => [...m, res.data]);
        setUploads((u) => u.filter((x) => x.key !== key));
      } else {
        setUploads((u) => u.map((x) => (x.key === key ? { ...x, error: res.error } : x)));
      }
    }));
  }, [media.length, uploads.length, postId, onMedia, toast]);

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setOver(false);
    void add(Array.from(e.dataTransfer.files));
  };

  const addLink = async () => {
    const url = link.trim();
    if (!url) return;
    setLinking(true);
    setLinkError(null);
    const res = await addEmbed(postId, url);
    setLinking(false);
    if (!res.ok) { setLinkError(res.error); return; }
    onMedia((m) => [...m, res.data]);
    setLink("");
  };

  const remove = async (id: string) => {
    const before = media;
    onMedia((m) => m.filter((x) => x.id !== id));
    setSelected(null);
    const res = await deleteMedia(postId, id);
    if (!res.ok) { onMedia(() => before); toast.error(res.error); }
  };

  const move = (id: string, d: -1 | 1) => {
    const i = media.findIndex((m) => m.id === id);
    const j = i + d;
    if (i < 0 || j < 0 || j >= media.length) return;
    const next = [...media];
    [next[i], next[j]] = [next[j]!, next[i]!];
    onMedia(() => next);
    onOrder(next.map((m) => m.id));
  };

  const sel = media.find((m) => m.id === selected) ?? null;
  const empty = media.length === 0 && uploads.length === 0;

  return (
    <div>
      <div
        onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)} onDrop={onDrop}
        className={cn("rounded-[20px] border-2 border-dashed transition-colors", over ? "border-accent bg-accent-soft/50" : "border-line-strong", empty ? "p-6 text-center" : "p-3")}
        data-testid="media-drop"
      >
        {empty ? (
          <>
            <span className="mx-auto mb-3 grid size-12 place-items-center rounded-full bg-accent-soft text-accent-deep" aria-hidden><ImagePlus size={20} /></span>
            <p className="text-[15px] font-semibold">Add photos or short clips</p>
            <p className="mx-auto mt-1 max-w-[36ch] text-[13px] leading-snug text-ink-3">Drop them here or pick from your phone. Where they were taken is removed before they are shared.</p>
            <Button variant="solid" className="mt-4 max-desk:h-11" onClick={() => picker.current?.click()}>Choose photos</Button>
          </>
        ) : (
          <div className="-mx-1 overflow-x-auto px-1 pb-1 scroll-thin">
            <div className="flex w-max gap-2.5">
              <Reorder.Group axis="x" values={media} onReorder={(next: PostMedia[]) => onMedia(() => next)} className="flex gap-2.5" as="div">
                {media.map((m, i) => (
                  <Reorder.Item key={m.id} value={m} as="div" onDragEnd={() => onOrder(media.map((x) => x.id))} whileDrag={{ scale: 1.06, zIndex: 5 }} className="shrink-0">
                    <Thumb m={m} index={i} count={media.length} selected={selected === m.id} onSelect={() => setSelected(selected === m.id ? null : m.id)} onMove={(d) => move(m.id, d)} />
                  </Reorder.Item>
                ))}
              </Reorder.Group>
              {uploads.map((u) => (
                <div key={u.key} className="relative size-[104px] shrink-0 overflow-hidden rounded-2xl bg-sunken desk:size-[112px]" role="status" aria-label={u.error ? `${u.name} did not upload: ${u.error}` : `Uploading ${u.name}, ${Math.round(u.progress * 100)}%`}>
                  {u.preview && !u.video ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={u.preview} alt="" className="size-full object-cover opacity-60" />
                  ) : <div className="skeleton size-full" />}
                  {u.error ? (
                    <div className="absolute inset-0 grid place-items-center bg-bad-soft/90 p-2 text-center text-[11px] font-semibold leading-tight text-bad">
                      {u.error}
                      <button type="button" onClick={() => setUploads((l) => l.filter((x) => x.key !== u.key))} aria-label="Dismiss" className="absolute right-1 top-1 grid size-6 place-items-center rounded-full bg-surface text-ink"><X size={12} /></button>
                    </div>
                  ) : (
                    <div className="absolute inset-x-2 bottom-2 h-1.5 overflow-hidden rounded-full bg-black/30"><div className="h-full origin-left rounded-full bg-white transition-transform duration-200" style={{ transform: `scaleX(${Math.max(0.04, u.progress)})` }} /></div>
                  )}
                </div>
              ))}
              {media.length + uploads.length < MAX ? (
                <button type="button" onClick={() => picker.current?.click()} className="grid size-[104px] shrink-0 place-items-center rounded-2xl border border-line-strong text-ink-2 hover:border-ink hover:text-ink desk:size-[112px]" aria-label="Add more photos or clips">
                  <span className="flex flex-col items-center gap-1 text-[12px] font-semibold"><ImagePlus size={20} aria-hidden />Add</span>
                </button>
              ) : null}
            </div>
          </div>
        )}
        <input ref={picker} type="file" accept="image/*,video/*" multiple className="sr-only" tabIndex={-1} aria-hidden onChange={(e) => { void add(Array.from(e.target.files ?? [])); e.target.value = ""; }} data-testid="media-input" />
      </div>

      {sel ? (
        <div className="anim-rise mt-3 rounded-2xl border border-line bg-paper/60 p-3" data-testid="media-detail">
          {sel.kind === "embed" ? (
            <p className="text-[13.5px] text-ink-2"><b className="font-semibold text-ink">{PROVIDER[sel.provider ?? "link"]} post</b>{sel.embed?.title ? ` · ${sel.embed.title}` : ""}. Readers see a preview and load it from {PROVIDER[sel.provider ?? "link"]} only if they tap.</p>
          ) : (
            <label className="block">
              <span className="mb-1.5 block text-[13px] font-semibold">Describe it <span className="font-normal text-ink-3">for people who cannot see it</span></span>
              <input
                key={sel.id} defaultValue={sel.alt} maxLength={300} placeholder="Tiled houses in Alfama, late afternoon"
                onBlur={(e) => { if (e.target.value.trim() !== sel.alt) onAlt(sel.id, e.target.value.trim()); }}
                onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }}
                className="h-11 w-full rounded-xl border border-line-strong bg-surface px-3 text-[14.5px] outline-none focus:border-ink"
              />
            </label>
          )}
          <div className="mt-2.5 flex items-center justify-between gap-2">
            <p className="text-[12px] text-ink-3">Drag to reorder. The first one is the cover.</p>
            <Button size="sm" variant="danger" icon={<Trash2 size={13} />} onClick={() => void remove(sel.id)} className="max-desk:h-11">Remove</Button>
          </div>
        </div>
      ) : null}

      <form className="mt-3" onSubmit={(e) => { e.preventDefault(); void addLink(); }}>
        <label className="flex h-12 items-center gap-2.5 rounded-2xl border border-line-strong bg-paper/60 pl-3.5 pr-1.5 focus-within:border-ink">
          <Link2 size={16} className="shrink-0 text-ink-3" aria-hidden />
          <span className="sr-only">Paste an Instagram, TikTok or YouTube link</span>
          <input value={link} onChange={(e) => { setLink(e.target.value); setLinkError(null); }} inputMode="url" placeholder="Paste an Instagram, TikTok or YouTube link" className="min-w-0 flex-1 bg-transparent text-[14.5px] outline-none" data-testid="embed-input" />
          <Button type="submit" size="sm" variant="solid" disabled={!link.trim() || linking} className="shrink-0">{linking ? "Adding…" : "Add"}</Button>
        </label>
        {linkError ? <p className="mt-1.5 text-[13px] font-medium text-bad" role="alert">{linkError}</p> : <p className="mt-1.5 text-[12px] text-ink-3">The post stays on their site: we show a preview, never a copy.</p>}
      </form>
    </div>
  );
}
