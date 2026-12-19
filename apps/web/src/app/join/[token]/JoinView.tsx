"use client";

import { ArrowRight, Link2Off, Users } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Avatar } from "@/components/social/Bits";
import { Logo } from "@/components/ui/Logo";
import { joinTrip, type JoinPreview } from "@/lib/social/api";

const shell = "mx-auto grid min-h-dvh max-w-[520px] content-center px-5 py-12";

/**
 * Where an invite link lands. It says who is planning what before asking for anything; joining needs an account,
 * since the trip then shows up on your list and you hear about changes.
 */
export function JoinView({ token, preview, signedIn, guest }: { token: string; preview: JoinPreview | null; signedIn: boolean; guest: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const next = `/login?next=${encodeURIComponent(`/join/${token}`)}`;

  if (!preview) {
    return (
      <main className={shell} data-testid="join-missing">
        <Logo className="mb-8" />
        <span className="grid size-14 place-items-center rounded-full bg-sunken text-ink-2"><Link2Off size={22} aria-hidden /></span>
        <h1 className="mt-4 font-display text-[40px] leading-[1.02]">This link does not lead anywhere</h1>
        <p className="mt-2 text-[15px] text-ink-2">It may have been mistyped, or the trip was deleted. Ask whoever sent it for a new one.</p>
        <Link href="/timeline" className="mt-6 inline-flex h-11 w-fit items-center rounded-full border border-line-strong px-5 text-[14px] font-semibold hover:border-ink">See trips people took</Link>
      </main>
    );
  }

  const join = async () => {
    setBusy(true);
    setError(null);
    const res = await joinTrip(token);
    if (!res.ok) {
      setBusy(false);
      if (res.status === 401) { router.push(next); return; }
      setError(res.code === "guest" ? "Joining needs an account. Create one and your trips come with you." : res.error);
      return;
    }
    router.push(`/trips/${res.data.tripId}/group`);
  };
  const who = preview.organizer?.name ?? "A friend";
  const others = Math.max(0, preview.members - 1);

  return (
    <main className={shell} data-testid="join" data-open={preview.open}>
      <Logo className="mb-8" />
      <div className="rounded-[26px] border border-line bg-surface p-5 shadow-card desk:p-7">
        <div className="flex items-center gap-3">
          {preview.organizer ? <Avatar person={preview.organizer} size={52} /> : <span className="grid size-[52px] place-items-center rounded-full bg-sunken"><Users size={20} aria-hidden /></span>}
          <p className="text-[14.5px] leading-snug text-ink-2"><b className="font-semibold text-ink">{who}</b> invited you to plan<span className="block text-[13px] text-ink-3">{others > 0 ? `${others} ${others === 1 ? "other person has" : "others have"} joined` : "You would be the first to join"}</span></p>
        </div>
        <h1 className="mt-5 font-display text-[42px] leading-[1.0] tracking-[-0.01em] desk:text-[52px]">{preview.title}</h1>
        <ul className="mt-4 space-y-1.5 text-[14px] text-ink-2">
          <li>See the whole plan as it comes together.</li>
          <li>Vote on the stays and choices still open. {who.split(" ")[0]} makes the final call.</li>
          <li>Split the cost by share at checkout.</li>
        </ul>

        <div className="mt-6">
          {!preview.open ? (
            <p className="rounded-2xl bg-sunken px-4 py-3 text-[14px] text-ink-2" role="status">This link is closed. Ask {who.split(" ")[0]} for a new one.</p>
          ) : !signedIn ? (
            <div className="flex flex-wrap gap-2">
              <Link href={next} className="inline-flex h-12 items-center gap-2 rounded-full bg-accent px-6 text-[15px] font-semibold text-accent-ink hover:bg-accent-deep">Sign in to join<ArrowRight size={16} aria-hidden /></Link>
              <p className="w-full text-[12.5px] text-ink-3">New here? The same page creates your account.</p>
            </div>
          ) : guest ? (
            <div>
              <p className="mb-3 text-[14px] text-ink-2">You are using Trip Studio without an account. Joining a trip needs one, and your own trips come with you.</p>
              <Link href={next} className="inline-flex h-12 items-center gap-2 rounded-full bg-accent px-6 text-[15px] font-semibold text-accent-ink hover:bg-accent-deep">Create an account<ArrowRight size={16} aria-hidden /></Link>
            </div>
          ) : (
            <button type="button" onClick={() => void join()} disabled={busy} className="inline-flex h-12 items-center gap-2 rounded-full bg-accent px-6 text-[15px] font-semibold text-accent-ink transition-transform duration-100 hover:bg-accent-deep active:scale-[0.96] disabled:opacity-60" data-testid="join-trip">
              {busy ? "Joining…" : "Join the trip"}<ArrowRight size={16} aria-hidden />
            </button>
          )}
          {error ? <p className="mt-3 text-[14px] text-bad" role="alert">{error}</p> : null}
        </div>
      </div>
      <p className="mt-5 text-center text-[12.5px] text-ink-3">Nothing is booked or charged by joining.</p>
    </main>
  );
}
