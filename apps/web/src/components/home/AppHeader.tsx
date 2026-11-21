"use client";

import { LogOut, SlidersHorizontal } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { cn } from "@/lib/cn";
import { supabaseBrowser } from "@/lib/supabase/client";
import { Logo } from "../ui/Logo";

const NAV = [["/", "Plan"], ["/trips", "Trips"], ["/me", "About you"]] as const;

export function AppHeader({ signedIn, overlay }: { signedIn: boolean; overlay?: boolean }) {
  const pathname = usePathname();
  const router = useRouter();
  // /admin is for accounts with an email, not for a guest session: the link shows for those only. The page itself
  // decides who gets in; this only saves the owner from having to know the address.
  const [account, setAccount] = useState(false);
  useEffect(() => {
    if (!signedIn) { setAccount(false); return; }
    let live = true;
    void supabaseBrowser().auth.getSession().then(({ data }) => { if (live) setAccount(Boolean(data.session?.user && !data.session.user.is_anonymous)); }).catch(() => { /* no link */ });
    return () => { live = false; };
  }, [signedIn]);
  const signOut = async () => {
    try { await supabaseBrowser().auth.signOut(); } catch { /* the cookie is cleared on the next request anyway */ }
    router.replace("/login");
    router.refresh();
  };
  return (
    <header className={cn("z-30 flex h-[62px] items-center pt-[env(safe-area-inset-top)] box-content justify-between gap-3 px-4 desk:px-8", overlay ? "absolute inset-x-0 top-0" : "border-b border-line")}>
      <Logo className={signedIn ? "max-[430px]:min-w-11 max-[430px]:justify-center" : undefined} wordmarkClassName={signedIn ? "max-[430px]:hidden" : undefined} />
      <nav className={cn("flex items-center gap-0.5 desk:gap-1", overlay && signedIn && "rounded-full bg-surface/95 p-1 shadow-card")} aria-label="Main">
        {signedIn ? NAV.map(([href, label]) => (
          <Link key={href} href={href} aria-current={pathname === href ? "page" : undefined} className={cn("inline-flex h-11 items-center whitespace-nowrap rounded-full px-3.5 text-[13.5px] font-semibold transition-colors desk:h-9 desk:px-3", pathname === href ? "bg-ink text-paper" : "text-ink-2 hover:bg-sunken hover:text-ink")}>{label}</Link>
        )) : null}
        {signedIn && account ? (
          <Link
            href="/admin" aria-current={pathname === "/admin" ? "page" : undefined} aria-label="Admin" title="Admin: agent models, flags and insights" data-testid="admin-link"
            className={cn("inline-flex size-11 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-full text-[13.5px] font-semibold transition-colors desk:h-9 desk:w-auto desk:px-3", pathname === "/admin" ? "bg-ink text-paper" : "text-ink-2 hover:bg-sunken hover:text-ink")}
          >
            <SlidersHorizontal size={15} aria-hidden /><span className="hidden desk:inline">Admin</span>
          </Link>
        ) : null}
        {signedIn ? (
          <button type="button" onClick={() => void signOut()} aria-label="Sign out" title="Sign out" className="ml-0.5 grid size-11 shrink-0 place-items-center rounded-full text-ink-2 hover:bg-sunken hover:text-ink desk:ml-1 desk:size-9" data-testid="sign-out"><LogOut size={16} /></button>
        ) : (
          <Link href="/login" className="inline-flex h-11 items-center whitespace-nowrap rounded-full bg-surface px-4 text-[13.5px] font-semibold shadow-card transition-transform duration-100 active:scale-95 desk:h-9" data-testid="sign-in-link">Sign in</Link>
        )}
      </nav>
    </header>
  );
}
