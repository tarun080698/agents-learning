"use client";

import type { GroupState, GroupTally, ProfileCard } from "@trip/protocol";
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { cn } from "@/lib/cn";
import { castVote, clearVote, fetchGroup } from "@/lib/social/api";
import { Avatar } from "../Bits";

export interface GroupApi {
  tripId: string;
  state: GroupState | null;
  /** Reloads the members, the invite and every tally. */
  refresh: () => Promise<void>;
  tally: (target: string) => GroupTally | null;
  /** Votes for a choice; voting for the one already picked takes the vote back. Resolves to the error, if any. */
  vote: (target: string, choice: string) => Promise<string | null>;
  setState: (s: GroupState) => void;
}

const Ctx = createContext<GroupApi | null>(null);

/** The group around a trip, when there is one. Pages without it simply render no tallies. */
export function useGroup(): GroupApi | null {
  return useContext(Ctx);
}

const POLL_MS = 30_000;

/**
 * Loads the trip's group (members, invite, tallies) and keeps the tallies fresh while the page is visible. A trip
 * nobody has joined still has a group state for its organizer; anyone not on the trip gets nothing (404).
 */
/** `fixture`: no network at all; votes apply locally (dev fixture pages). */
export function GroupProvider({ tripId, initial = null, fixture = false, children }: { tripId: string; initial?: GroupState | null; fixture?: boolean; children: ReactNode }) {
  const [state, setState] = useState<GroupState | null>(initial);
  const refresh = useCallback(async () => {
    if (fixture) return;
    const res = await fetchGroup(tripId);
    if (res.ok) setState(res.data);
  }, [tripId, fixture]);
  useEffect(() => {
    if (fixture) return;
    if (!initial) void refresh();
    const tick = () => { if (document.visibilityState === "visible") void refresh(); };
    const t = setInterval(tick, POLL_MS);
    document.addEventListener("visibilitychange", tick);
    return () => { clearInterval(t); document.removeEventListener("visibilitychange", tick); };
  }, [refresh, initial, fixture]);

  const tally = useCallback((target: string) => state?.tallies.find((t) => t.target === target) ?? null, [state]);
  const vote = useCallback(async (target: string, choice: string): Promise<string | null> => {
    if (!state) return "The group is still loading.";
    const mine = state.tallies.find((t) => t.target === target)?.mine ?? null;
    const me = state.members.find((m) => m.profile.userId === state.you.userId)?.profile;
    // Optimistic: move my vote, keep everyone else's.
    setState((s) => (s ? { ...s, tallies: applyVote(s.tallies, target, mine === choice ? null : choice, me) } : s));
    if (fixture) return null;
    const res = mine === choice ? await clearVote(tripId, target) : await castVote(tripId, target, choice);
    if (!res.ok) { void refresh(); return res.error; }
    setState((s) => (s ? { ...s, tallies: mergeTallies(s.tallies, res.data.tallies) } : s));
    return null;
  }, [state, tripId, refresh, fixture]);

  const api = useMemo<GroupApi>(() => ({ tripId, state, refresh, tally, vote, setState }), [tripId, state, refresh, tally, vote]);
  return <Ctx.Provider value={api}>{children}</Ctx.Provider>;
}

function mergeTallies(old: GroupTally[], next: GroupTally[]): GroupTally[] {
  const byTarget = new Map(old.map((t) => [t.target, t]));
  for (const t of next) byTarget.set(t.target, t);
  return [...byTarget.values()];
}

function applyVote(tallies: GroupTally[], target: string, choice: string | null, me: ProfileCard | undefined): GroupTally[] {
  const cur = tallies.find((t) => t.target === target) ?? { target, counts: {}, voters: {}, mine: null };
  const counts = { ...cur.counts };
  const voters: Record<string, ProfileCard[]> = { ...cur.voters };
  if (cur.mine) {
    counts[cur.mine] = Math.max(0, (counts[cur.mine] ?? 1) - 1);
    voters[cur.mine] = (voters[cur.mine] ?? []).filter((p) => p.userId !== me?.userId);
  }
  if (choice) {
    counts[choice] = (counts[choice] ?? 0) + 1;
    voters[choice] = [...(voters[choice] ?? []), ...(me ? [me] : [])];
  }
  const next = { target, counts, voters, mine: choice };
  return tallies.some((t) => t.target === target) ? tallies.map((t) => (t.target === target ? next : t)) : [...tallies, next];
}

/** Overlapping faces, then a count. "+2" past three faces. */
export function FaceStack({ people, size = 22, max = 3, className, ring = "ring-surface" }: { people: ProfileCard[]; size?: number; max?: number; className?: string; ring?: string }) {
  const shown = people.slice(0, max);
  return (
    <span className={cn("inline-flex items-center", className)} aria-hidden>
      {shown.map((p, i) => <Avatar key={p.userId} person={p} size={size} className={cn("ring-2", ring, i > 0 && "-ml-1.5")} />)}
      {people.length > max ? <span className={cn("-ml-1.5 grid place-items-center rounded-full bg-sunken text-[10px] font-bold text-ink-2 ring-2", ring)} style={{ width: size, height: size }}>+{people.length - max}</span> : null}
    </span>
  );
}

/** "June and Omar", "June, Omar and 2 more". */
export function firstNames(people: ProfileCard[]): string {
  const n = people.map((p) => p.name.split(" ")[0] || p.handle);
  return n.length <= 2 ? n.join(" and ") : `${n.slice(0, 2).join(", ")} and ${n.length - 2} more`;
}

/**
 * Who voted for one choice: faces and a count, on an option tile or a duel side. Shows nothing until someone votes,
 * and nothing at all on a trip nobody has joined. `onPhoto` for tiles that sit on an image.
 */
export function VoteTally({ target, choice, onPhoto, className }: { target: string; choice: string; onPhoto?: boolean; className?: string }) {
  const group = useGroup();
  const t = group?.tally(target);
  if (!group?.state || group.state.members.length < 2 || !t) return null;
  const people = t.voters[choice] ?? [];
  const n = t.counts[choice] ?? people.length;
  if (n <= 0) return null;
  const label = `${n} ${n === 1 ? "vote" : "votes"}${people.length ? `: ${firstNames(people)}` : ""}`;
  return (
    <span
      className={cn("inline-flex h-7 items-center gap-1.5 rounded-full pl-0.5 pr-2 text-[12px] font-semibold tnum", onPhoto ? "bg-black/55 text-white backdrop-blur-sm" : "bg-sunken text-ink-2", className)}
      title={label} role="img" aria-label={label} data-testid="vote-tally"
    >
      <FaceStack people={people} size={22} ring={onPhoto ? "ring-black/30" : "ring-sunken"} />
      {n}
    </span>
  );
}
