"use client";

import type { Profile, ProfileCard } from "@trip/protocol";
import { Camera, Plane, Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Avatar } from "@/components/social/Bits";
import { Panel } from "@/components/social/Panel";
import { AirportSuggestions } from "@/components/studio/AirportField";
import { Button } from "@/components/ui/Button";
import { useToast } from "@/components/ui/Toast";
import { airportByCode } from "@/lib/airports";
import { cn } from "@/lib/cn";
import { patchProfile, removeAvatar, uploadAvatar, type ProfileEdit } from "@/lib/social/api";

const HANDLE = /^[a-z0-9_]{3,24}$/;

/**
 * A square portrait, re-drawn in the browser at 512 px: smaller to send, and the camera's metadata (where the photo
 * was taken) never leaves the phone.
 */
async function squareJpeg(file: File, size = 512): Promise<Blob> {
  const bitmap = await createImageBitmap(file).catch(() => null);
  if (!bitmap) return file;
  const side = Math.min(bitmap.width, bitmap.height);
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (!ctx) return file;
  ctx.drawImage(bitmap, (bitmap.width - side) / 2, (bitmap.height - side) / 2, side, side, 0, 0, size, size);
  bitmap.close?.();
  return await new Promise<Blob>((resolve) => canvas.toBlob((b) => resolve(b ?? file), "image/jpeg", 0.86));
}

function Field({ label, hint, error, children, htmlFor }: { label: string; hint?: React.ReactNode; error?: string | null; children: React.ReactNode; htmlFor: string }) {
  return (
    <div className="py-2.5">
      <div className="mb-1.5 flex items-baseline justify-between gap-3"><label htmlFor={htmlFor} className="text-[13.5px] font-semibold">{label}</label>{hint ? <span className="text-[12px] text-ink-3 tnum">{hint}</span> : null}</div>
      {children}
      {error ? <p className="mt-1.5 text-[13px] font-medium text-bad" role="alert">{error}</p> : null}
    </div>
  );
}

const input = "h-12 w-full rounded-2xl border border-line-strong bg-paper/60 px-3.5 text-[15px] outline-none focus:border-ink";

export function EditProfileSheet({ open, onClose, profile, onSaved }: { open: boolean; onClose: () => void; profile: Profile; onSaved: (card: ProfileCard) => void }) {
  const router = useRouter();
  const toast = useToast();
  const [name, setName] = useState(profile.name);
  const [handle, setHandle] = useState(profile.handle);
  const [bio, setBio] = useState(profile.bio);
  const [airport, setAirport] = useState(profile.homeAirport ?? "");
  const [avatar, setAvatar] = useState(profile.avatar);
  const [uploading, setUploading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<{ handle?: string; name?: string; bio?: string; airport?: string; form?: string }>({});
  const file = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setName(profile.name); setHandle(profile.handle); setBio(profile.bio); setAirport(profile.homeAirport ?? ""); setAvatar(profile.avatar); setErrors({});
  }, [open, profile]);

  const code = airport.trim().toUpperCase();
  const handleOk = HANDLE.test(handle);
  const airportOk = code === "" || /^[A-Z]{3}$/.test(code);

  const pick = async (f: File | undefined) => {
    if (!f) return;
    if (!f.type.startsWith("image/")) { toast.error("Pick a photo (JPEG, PNG or HEIC)."); return; }
    setUploading(true);
    const blob = await squareJpeg(f);
    const preview = URL.createObjectURL(blob);
    setAvatar(preview);
    const res = await uploadAvatar(blob);
    setUploading(false);
    if (!res.ok) { setAvatar(profile.avatar); toast.error(res.error); return; }
    setAvatar(res.data.avatarUrl);
    onSaved({ ...profile, avatar: res.data.avatarUrl });
    router.refresh();
  };

  const clearPhoto = async () => {
    setUploading(true);
    const res = await removeAvatar();
    setUploading(false);
    if (!res.ok) { toast.error(res.error); return; }
    setAvatar(null);
    onSaved({ ...profile, avatar: null });
    router.refresh();
  };

  const save = async () => {
    const next: typeof errors = {};
    if (!handleOk) next.handle = "3 to 24 lowercase letters, numbers or underscores.";
    if (!name.trim()) next.name = "Add the name people will see.";
    if (!airportOk) next.airport = "Use the three-letter code, like JFK.";
    if (Object.keys(next).length) { setErrors(next); return; }
    const patch: ProfileEdit = {};
    if (name.trim() !== profile.name) patch.name = name.trim();
    if (handle !== profile.handle) patch.handle = handle;
    if (bio.trim() !== profile.bio) patch.bio = bio.trim();
    if ((code || null) !== (profile.homeAirport ?? null)) patch.homeAirport = code || null;
    if (Object.keys(patch).length === 0) { onClose(); return; }
    setBusy(true);
    const res = await patchProfile(patch);
    setBusy(false);
    if (!res.ok) {
      if (res.code === "handle_taken" || res.code === "handle") setErrors({ handle: res.error });
      else if (res.code === "name") setErrors({ name: res.error });
      else if (res.code === "bio") setErrors({ bio: res.error });
      else if (res.code === "airport") setErrors({ airport: res.error });
      else setErrors({ form: res.error });
      return;
    }
    onSaved(res.data);
    toast.ok("Profile saved.");
    onClose();
    if (res.data.handle !== profile.handle) router.replace(`/u/${res.data.handle}`);
    else router.refresh();
  };

  const known = airportByCode(code);
  return (
    <Panel
      open={open} onClose={() => { if (!busy) onClose(); }} title="Edit profile" eyebrow="What others see" testId="edit-profile-sheet"
      footer={
        <div>
          {errors.form ? <p className="mb-2 rounded-xl bg-bad-soft px-3 py-2 text-[13px] font-medium text-bad" role="alert">{errors.form}</p> : null}
          <Button variant="primary" size="lg" className="w-full" disabled={busy || uploading} onClick={() => void save()} data-testid="profile-save">{busy ? "Saving…" : "Save"}</Button>
        </div>
      }
    >
      <div className="flex items-center gap-4 py-2">
        <div className="relative">
          <Avatar person={{ name, handle, avatar }} size={76} />
          {uploading ? <span className="skeleton absolute inset-0 rounded-full opacity-70" aria-hidden /> : null}
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" icon={<Camera size={15} />} onClick={() => file.current?.click()} disabled={uploading} className="max-desk:h-11">{avatar ? "Change photo" : "Add a photo"}</Button>
          {avatar ? <Button variant="quiet" icon={<Trash2 size={15} />} onClick={() => void clearPhoto()} disabled={uploading} className="max-desk:h-11">Remove</Button> : null}
          <input ref={file} type="file" accept="image/*" className="sr-only" tabIndex={-1} aria-hidden onChange={(e) => { void pick(e.target.files?.[0]); e.target.value = ""; }} />
        </div>
      </div>
      <p className="-mt-0.5 mb-1 text-[12px] text-ink-3">Cropped to a square in your browser. Where it was taken is never sent.</p>

      <Field label="Name" htmlFor="pf-name" error={errors.name}>
        <input id="pf-name" value={name} onChange={(e) => setName(e.target.value.slice(0, 60))} className={input} autoComplete="name" />
      </Field>
      <Field label="Handle" htmlFor="pf-handle" error={errors.handle} hint={handle !== profile.handle && handleOk ? `/u/${handle}` : null}>
        <div className={cn("flex h-12 items-center rounded-2xl border bg-paper/60 pl-3.5 focus-within:border-ink", errors.handle || (!handleOk && handle) ? "border-bad" : "border-line-strong")}>
          <span className="text-[15px] text-ink-3" aria-hidden>@</span>
          <input
            id="pf-handle" value={handle} onChange={(e) => { setHandle(e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, "").slice(0, 24)); setErrors((x) => ({ ...x, handle: undefined })); }}
            autoCapitalize="none" autoCorrect="off" spellCheck={false} className="h-full min-w-0 flex-1 bg-transparent pl-0.5 pr-3.5 text-[15px] outline-none" aria-describedby="pf-handle-note"
          />
        </div>
        <p id="pf-handle-note" className="mt-1.5 text-[12px] text-ink-3">Letters, numbers and underscores. Old links stop working when it changes.</p>
      </Field>
      <Field label="Bio" htmlFor="pf-bio" error={errors.bio} hint={`${bio.length}/280`}>
        <textarea id="pf-bio" value={bio} onChange={(e) => setBio(e.target.value.slice(0, 280))} rows={3} placeholder="Slow mornings, long lunches, one museum a day." className="w-full resize-none rounded-2xl border border-line-strong bg-paper/60 px-3.5 py-3 text-[15px] leading-snug outline-none focus:border-ink" />
      </Field>
      <Field label="Home airport" htmlFor="pf-airport" error={errors.airport} hint={known ? known.city : null}>
        <div className="flex h-12 items-center gap-2.5 rounded-2xl border border-line-strong bg-paper/60 px-3.5 focus-within:border-ink">
          <Plane size={16} className="text-ink-3" aria-hidden />
          <input id="pf-airport" value={airport} onChange={(e) => setAirport(e.target.value.slice(0, 40))} placeholder="JFK" autoCapitalize="characters" autoComplete="off" spellCheck={false} className="min-w-0 flex-1 bg-transparent font-mono text-[15px] uppercase tracking-wider outline-none placeholder:normal-case placeholder:tracking-normal" />
        </div>
        <AirportSuggestions query={/^[A-Za-z]{3}$/.test(airport.trim()) ? "" : airport} current={{ airport: code || null }} selected={code || null} onPick={(a) => setAirport(a.code)} className="mt-2" />
        <p className="mt-1.5 text-[12px] text-ink-3">Shown on your profile, and used for the From your airport tab.</p>
      </Field>
    </Panel>
  );
}
