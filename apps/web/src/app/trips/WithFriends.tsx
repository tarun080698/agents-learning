"use client";

import { ArrowRight, Users } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import { Avatar } from "@/components/social/Bits";
import { statusLabel } from "@/lib/format";
import { fetchMyGroups, type GroupTripRow } from "@/lib/social/api";
import type { TripStatus } from "@trip/protocol";

/** Trips someone else is planning that you joined. Shows nothing until there is one. */
export function WithFriends({ className = "mt-12" }: { className?: string }) {
  const [rows, setRows] = useState<GroupTripRow[] | null>(null);
  useEffect(() => {
    let live = true;
    void fetchMyGroups().then((r) => { if (live) setRows(r.ok ? r.data.trips : []); });
    return () => { live = false; };
  }, []);
  if (!rows || rows.length === 0) return null;
  return (
    <section className={className} aria-labelledby="friends-h" data-testid="with-friends">
      <p className="eyebrow mb-1.5">Planning together</p>
      <h2 id="friends-h" className="mb-4 font-display text-[36px] leading-none desk:text-[44px]">With friends</h2>
      <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 desk:grid-cols-3">
        {rows.map((t) => (
          <li key={t.tripId}>
            <Link href={`/trips/${encodeURIComponent(t.tripId)}/group`} className="group flex h-full items-center gap-3 rounded-[22px] border border-line bg-surface p-4 shadow-card transition-colors hover:border-line-strong">
              {t.organizer ? <Avatar person={t.organizer} size={44} /> : <span className="grid size-11 place-items-center rounded-full bg-sunken"><Users size={18} aria-hidden /></span>}
              <span className="min-w-0 flex-1 leading-tight">
                <span className="block truncate font-display text-[22px]">{t.title}</span>
                <span className="mt-0.5 block truncate text-[12.5px] text-ink-3">{t.organizer ? `${t.organizer.name.split(" ")[0]}'s trip` : "A friend's trip"} · {t.members} going · {statusLabel(t.status as TripStatus)}</span>
              </span>
              <ArrowRight size={16} className="shrink-0 text-ink-3 transition-transform group-hover:translate-x-0.5" aria-hidden />
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
