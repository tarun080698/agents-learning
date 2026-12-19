"use client";

import type { PostDetail } from "@trip/protocol";
import { Share } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import { ShareKitSheet } from "@/components/share-kit";
import { Button } from "@/components/ui/Button";
import { Logo } from "@/components/ui/Logo";

const LINKS: [string, string][] = [
  ["Portugal", "/dev/share-kit"],
  ["Two weeks", "/dev/share-kit?trip=long"],
  ["Solo, demo", "/dev/share-kit?trip=solo"],
  ["No photos", "/dev/share-kit?photos=none"],
  ["Demo mark", "/dev/share-kit?demo=1"],
];

export function DevShareKit({ post, fixture, startOpen }: { post: PostDetail; fixture: string; startOpen: boolean }) {
  const [open, setOpen] = useState(false);
  useEffect(() => { if (startOpen) setOpen(true); }, [startOpen]);
  return (
    <main className="mx-auto min-h-dvh max-w-[640px] px-5 py-6">
      <Logo />
      <p className="eyebrow mt-8">Fixture · {fixture}</p>
      <h1 className="display mt-2 text-[44px]">{post.summary.title}</h1>
      <p className="mt-2 text-[15px] text-ink-2">The share kit: story cards and a route reel, rendered on canvas from the post summary.</p>
      <div className="mt-6 flex flex-wrap gap-2">
        <Button variant="primary" size="lg" icon={<Share size={16} />} onClick={() => setOpen(true)} data-testid="open-share-kit">Share to stories</Button>
      </div>
      <nav className="mt-8 flex flex-wrap gap-2 text-[13.5px]" aria-label="Fixtures">
        {LINKS.map(([label, href]) => (
          <Link key={href} href={href} className="inline-flex min-h-11 items-center rounded-full border border-line-strong px-3 py-1.5 hover:bg-sunken">{label}</Link>
        ))}
      </nav>
      <ShareKitSheet open={open} onClose={() => setOpen(false)} post={post} />
    </main>
  );
}
