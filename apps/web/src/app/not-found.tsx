import Link from "next/link";
import { Logo } from "@/components/ui/Logo";

export default function NotFound() {
  return (
    <div className="grid min-h-dvh place-items-center px-6 text-center">
      <div className="max-w-sm">
        <div className="mb-6 flex justify-center"><Logo /></div>
        <p className="eyebrow mb-2">404</p>
        <h1 className="display text-[40px]">Nothing at this address</h1>
        <p className="mt-2 text-ink-2">The page may have moved, or the link was cut short on the way here.</p>
        <Link href="/" className="mt-6 inline-flex h-11 items-center rounded-full bg-ink px-5 text-[14.5px] font-semibold text-paper">Plan a trip</Link>
      </div>
    </div>
  );
}
