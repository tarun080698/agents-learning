"use client";

import type { GroupMember } from "@trip/protocol";
import { Check, Link2, Minus, Plus, Share2, UserMinus, Users } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { useToast } from "@/components/ui/Toast";
import { cn } from "@/lib/cn";
import { shortDate } from "@/lib/format";
import { formatMoney } from "@/lib/money";
import { closeInvites, openInvite, removeMember, setShareWeight } from "@/lib/social/api";
import { Avatar } from "../Bits";
import { Panel } from "../Panel";
import { FaceStack, useGroup } from "./GroupContext";

/** Each person's part of a total by share weight. Whole units; what rounding leaves goes to the organizer. */
export function splitByWeight(total: number, members: Pick<GroupMember, "shareWeight" | "role">[]): number[] {
  const sum = members.reduce((a, m) => a + Math.max(0, m.shareWeight), 0);
  if (sum <= 0 || total <= 0) return members.map(() => 0);
  const parts = members.map((m) => Math.floor((total * Math.max(0, m.shareWeight)) / sum));
  const left = total - parts.reduce((a, b) => a + b, 0);
  const lead = members.findIndex((m) => m.role === "organizer" && m.shareWeight > 0);
  const i = lead >= 0 ? lead : members.findIndex((m) => m.shareWeight > 0);
  if (i >= 0) parts[i]! += left;
  return parts;
}

const SHARE_LABEL = (w: number) => (w <= 0 ? "Covered" : w === 1 ? "Equal share" : w === 2 ? "Double share" : `${w}× share`);

function ShareStepper({ value, onChange, disabled, name }: { value: number; onChange: (v: number) => void; disabled?: boolean; name: string }) {
  return (
    <div className="inline-flex items-center rounded-full border border-line-strong bg-surface" role="group" aria-label={`${name}'s share of the cost`}>
      <button type="button" onClick={() => onChange(Math.max(0, value - 1))} disabled={disabled || value <= 0} aria-label={`Smaller share for ${name}`} className="tap grid size-9 place-items-center rounded-full text-ink-2 hover:text-ink disabled:opacity-35"><Minus size={14} /></button>
      <span className="min-w-[2ch] text-center font-mono text-[13px] font-semibold tnum" aria-live="polite">{value}</span>
      <button type="button" onClick={() => onChange(Math.min(2, value + 1))} disabled={disabled || value >= 2} aria-label={`Larger share for ${name}`} className="tap grid size-9 place-items-center rounded-full text-ink-2 hover:text-ink disabled:opacity-35"><Plus size={14} /></button>
    </div>
  );
}

/**
 * The organizer's "Plan together" sheet: the invite link, who is in, and how the cost splits. Friends vote on what is
 * still open; the organizer still makes every choice.
 */
export function GroupSheet({ open, onClose, total, currency }: { open: boolean; onClose: () => void; total: number; currency: string }) {
  const group = useGroup();
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const state = group?.state ?? null;
  if (!group) return null;
  const members = state?.members ?? [];
  const invite = state?.invite ?? null;
  const parts = splitByWeight(Math.round(total), members);
  const full = state ? members.length >= state.maxMembers : false;

  const makeLink = async () => {
    setBusy("invite");
    const res = await openInvite(group.tripId);
    setBusy(null);
    if (!res.ok) { toast.error(res.error); return; }
    await group.refresh();
  };
  const closeLink = async () => {
    setBusy("close");
    const res = await closeInvites(group.tripId);
    setBusy(null);
    if (!res.ok) { toast.error(res.error); return; }
    toast.ok("Link turned off. Nobody new can join with it.");
    await group.refresh();
  };
  const copy = async () => {
    if (!invite) return;
    try { await navigator.clipboard.writeText(invite.url); setCopied(true); setTimeout(() => setCopied(false), 1800); } catch { toast.error("Copy did not work here. Select the link and copy it."); }
  };
  const share = async () => {
    if (!invite) return;
    const text = `Help me plan ${state?.title ?? "this trip"}: vote on the open choices.`;
    if (typeof navigator !== "undefined" && "share" in navigator) {
      try { await navigator.share({ title: state?.title ?? "Trip Studio", text, url: invite.url }); return; } catch { /* cancelled */ return; }
    }
    void copy();
  };
  const weigh = async (m: GroupMember, w: number) => {
    if (!state) return;
    group.setState({ ...state, members: state.members.map((x) => (x.profile.userId === m.profile.userId ? { ...x, shareWeight: w } : x)) });
    const res = await setShareWeight(group.tripId, m.profile.userId, w);
    if (!res.ok) { toast.error(res.error); void group.refresh(); }
  };
  const remove = async (m: GroupMember) => {
    setBusy(`rm:${m.profile.userId}`);
    const res = await removeMember(group.tripId, m.profile.userId);
    setBusy(null);
    if (!res.ok) { toast.error(res.error); return; }
    toast.ok(`${m.profile.name} is off the trip.`);
    await group.refresh();
  };

  return (
    <Panel open={open} onClose={onClose} title="Plan together" eyebrow={members.length > 1 ? `${members.length} of ${state?.maxMembers ?? 12} travelers` : "Invite friends"} testId="group-sheet">
      <p className="text-[14.5px] leading-relaxed text-ink-2">Friends see the plan and vote on what is still open. You still make every choice, and at checkout the cost splits by the shares below.</p>

      <section className="mt-5 rounded-2xl border border-line bg-paper/60 p-3.5" aria-labelledby="invite-h">
        <h3 id="invite-h" className="eyebrow mb-2">Invite link</h3>
        {!state ? <div className="skeleton h-11 rounded-xl" /> : invite ? (
          <>
            <div className="flex items-center gap-2">
              <input readOnly value={invite.url} onFocus={(e) => e.currentTarget.select()} aria-label="Invite link" className="h-11 min-w-0 flex-1 rounded-xl border border-line-strong bg-surface px-3 font-mono text-[12.5px] text-ink-2 outline-none focus:border-ink" />
              <Button variant="solid" icon={copied ? <Check size={15} /> : <Link2 size={15} />} className="h-11 shrink-0" onClick={() => void copy()}>{copied ? "Copied" : "Copy"}</Button>
            </div>
            <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 text-[12.5px] text-ink-3">
              <span>Works until {shortDate(invite.expiresAt)} · {invite.usesLeft} {invite.usesLeft === 1 ? "join" : "joins"} left</span>
              <span className="flex gap-1">
                <Button variant="quiet" size="sm" icon={<Share2 size={14} />} className="max-desk:h-11" onClick={() => void share()}>Share</Button>
                <Button variant="quiet" size="sm" className="text-bad max-desk:h-11" disabled={busy != null} onClick={() => void closeLink()}>{busy === "close" ? "Turning off…" : "Turn off"}</Button>
              </span>
            </div>
          </>
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="max-w-[36ch] text-[13.5px] text-ink-2">{full ? "The trip is full." : "One link for everyone. Anyone with it can join until it runs out or you turn it off."}</p>
            <Button variant="primary" icon={<Link2 size={15} />} className="h-11" disabled={busy != null || full} onClick={() => void makeLink()} data-testid="make-invite">{busy === "invite" ? "Making a link…" : "Get an invite link"}</Button>
          </div>
        )}
      </section>

      <section className="mt-5" aria-labelledby="members-h">
        <div className="mb-2 flex items-baseline justify-between">
          <h3 id="members-h" className="eyebrow">Who is going</h3>
          {total > 0 ? <span className="text-[12px] text-ink-3">About {formatMoney(total, currency)} in all</span> : null}
        </div>
        {!state ? <div className="space-y-2"><div className="skeleton h-14 rounded-xl" /><div className="skeleton h-14 rounded-xl" /></div> : members.length === 0 ? null : (
          <ul className="divide-y divide-line rounded-2xl border border-line bg-surface">
            {members.map((m, i) => {
              const organizer = m.role === "organizer";
              return (
                <li key={m.profile.userId} className="flex items-center gap-3 px-3 py-2.5" data-testid="group-member">
                  <Avatar person={m.profile} size={36} />
                  <div className="min-w-0 flex-1 leading-tight">
                    <p className="truncate text-[14.5px] font-semibold">{m.profile.name}{m.profile.userId === state.you.userId ? <span className="font-normal text-ink-3"> (you)</span> : null}</p>
                    <p className="truncate text-[12.5px] text-ink-3">{organizer ? "Organizer · " : ""}{SHARE_LABEL(m.shareWeight)}{total > 0 ? ` · ${formatMoney(parts[i] ?? 0, currency)}` : ""}</p>
                  </div>
                  <ShareStepper value={m.shareWeight} name={m.profile.name} onChange={(w) => void weigh(m, w)} />
                  {!organizer ? (
                    <button type="button" onClick={() => void remove(m)} disabled={busy != null} aria-label={`Remove ${m.profile.name} from the trip`} title="Remove from the trip" className="tap grid size-9 shrink-0 place-items-center rounded-full text-ink-3 hover:bg-sunken hover:text-bad disabled:opacity-40"><UserMinus size={15} /></button>
                  ) : <span className="size-9 shrink-0" aria-hidden />}
                </li>
              );
            })}
          </ul>
        )}
        {state && members.length <= 1 ? <p className="mt-2.5 flex items-center gap-2 text-[13px] text-ink-3"><Users size={14} aria-hidden />Nobody has joined yet. Send the link to the people coming with you.</p> : null}
        <p className="mt-2.5 text-[12.5px] leading-snug text-ink-3">Shares: 0 means covered by the others, 1 an equal share, 2 a double share. Amounts are a guide from the plan&apos;s total; checkout splits the real prices the same way.</p>
      </section>
    </Panel>
  );
}

/** The trip bar's way into the group: faces once people have joined (a count badge on phones), otherwise "Plan together". */
export function PlanTogetherButton({ onOpen }: { onOpen: () => void }) {
  const group = useGroup();
  const members = group?.state?.members ?? [];
  const others = members.filter((m) => m.role !== "organizer").map((m) => m.profile);
  if (!group?.state || group.state.you.role !== "organizer") return null;
  return (
    <button
      type="button" onClick={onOpen} data-testid="plan-together"
      aria-label={others.length ? `${others.length + 1} going: plan together with ${others.length} ${others.length === 1 ? "friend" : "friends"}` : "Plan together: invite friends to vote"}
      className="relative inline-flex size-11 shrink-0 items-center justify-center gap-1.5 rounded-full border border-line bg-surface text-[13px] font-semibold text-ink-2 transition-colors hover:border-ink hover:text-ink desk:h-10 desk:w-auto desk:px-3"
    >
      {others.length ? <span className="hidden desk:inline-flex"><FaceStack people={others} size={26} /></span> : null}
      <Users size={16} aria-hidden className={cn(others.length > 0 && "desk:hidden")} />
      <span className="hidden desk:inline">{others.length ? `${others.length + 1} going` : "Plan together"}</span>
      {others.length ? <span className="absolute -right-0.5 -top-0.5 grid min-w-[18px] place-items-center rounded-full bg-accent px-1 text-[10.5px] font-bold leading-[18px] text-accent-ink desk:hidden" aria-hidden>{others.length + 1}</span> : null}
    </button>
  );
}

/** Button and sheet together, for the trip bar. */
export function PlanTogether({ total, currency }: { total: number; currency: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <PlanTogetherButton onOpen={() => setOpen(true)} />
      <GroupSheet open={open} onClose={() => setOpen(false)} total={total} currency={currency} />
    </>
  );
}
