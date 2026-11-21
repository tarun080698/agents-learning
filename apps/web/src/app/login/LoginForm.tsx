"use client";

import { ArrowRight, UserRound } from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { Logo } from "@/components/ui/Logo";
import { supabaseBrowser } from "@/lib/supabase/client";
import { useHydrated } from "@/lib/useHydrated";

const PENDING_PROMPT_KEY = "pendingPrompt";

/** Only same-site paths are followed after sign-in. */
function safeNext(raw: string | null): string {
  if (!raw || !raw.startsWith("/") || raw.startsWith("//") || raw.startsWith("/\\")) return "/";
  return raw;
}

export function LoginForm() {
  const router = useRouter();
  const params = useSearchParams();
  const [mode, setMode] = useState<"in" | "up">("in");
  const hydrated = useHydrated();
  const [busy, setBusy] = useState<"form" | "guest" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [waiting, setWaiting] = useState<string | null>(null);

  useEffect(() => {
    try { setWaiting(sessionStorage.getItem(PENDING_PROMPT_KEY)); } catch { /* optional */ }
  }, []);

  const done = () => {
    let next = safeNext(params.get("next"));
    // A prompt typed before signing in is carried along and sent as soon as the home page loads.
    if (waiting && next === "/") next = `/?prompt=${encodeURIComponent(waiting)}`;
    router.replace(next);
    router.refresh();
  };

  const submit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (busy) return;
    // Read straight from the form: the fields are uncontrolled so nothing typed early is lost.
    const form = new FormData(e.currentTarget);
    const creds = { email: String(form.get("email") ?? "").trim(), password: String(form.get("password") ?? "") };
    setBusy("form"); setError(null);
    try {
      const supabase = supabaseBrowser();
      const { data, error: err } = mode === "in" ? await supabase.auth.signInWithPassword(creds) : await supabase.auth.signUp(creds);
      if (err) { setError(mode === "in" && /invalid/i.test(err.message) ? "That email and password do not match." : err.message); return; }
      if (!data.session) { setError("Account created. Sign in to continue."); setMode("in"); return; }
      done();
    } catch { setError("We could not reach the sign-in service. Try again."); }
    finally { setBusy(null); }
  };

  const guest = async () => {
    if (busy) return;
    setBusy("guest"); setError(null);
    try {
      const { error: err } = await supabaseBrowser().auth.signInAnonymously();
      if (err) { setError(err.message); return; }
      done();
    } catch { setError("We could not reach the sign-in service. Try again."); }
    finally { setBusy(null); }
  };

  const field = "h-12 w-full rounded-2xl border border-line-strong bg-surface px-4 text-[16px] outline-none transition-colors focus:border-ink";

  return (
    <div className="grid min-h-dvh desk:grid-cols-[1.1fr_1fr]">
      <section className="relative isolate hidden overflow-hidden bg-ink p-10 text-paper desk:flex desk:flex-col desk:justify-between">
        <div aria-hidden className="absolute -bottom-[26%] -left-[12%] -z-10 size-[78%] rounded-full bg-accent" />
        <span className="font-display text-[24px]">Trip Studio</span>
        <div>
          <p className="font-display text-[76px] leading-[0.94] tracking-[-0.02em]">A trip you would <span className="italic">actually</span> book. In about five minutes.</p>
          <p className="mt-6 max-w-[40ch] text-[15px] leading-relaxed opacity-75">One sentence in. A crew researches flights, stays and days; you tap through the decisions and lock the plan.</p>
        </div>
        <p className="font-mono text-[11px] uppercase tracking-[0.16em] opacity-60">Draft first · three options · you pick</p>
      </section>

      <main className="flex flex-col justify-center px-5 py-10 desk:px-16">
        <div className="mx-auto w-full max-w-[400px]">
          <Logo className="mb-10 desk:hidden" />
          <h1 className="font-display text-[46px] leading-none">{mode === "in" ? "Welcome back" : "Create your account"}</h1>
          <p className="mt-2.5 text-[15px] text-ink-2">{waiting ? <>Your idea is saved: <b className="font-semibold text-ink">“{waiting.length > 60 ? `${waiting.slice(0, 60)}…` : waiting}”</b>. Sign in and we start on it.</> : "Sign in to plan, resume and share your trips."}</p>

          <form onSubmit={submit} method="post" className="mt-7 space-y-3" data-testid="login-form" data-hydrated={hydrated}>
            <div>
              <label htmlFor="email" className="mb-1.5 block text-[13px] font-semibold text-ink-2">Email</label>
              <input id="email" name="email" type="email" autoComplete="email" required className={field} placeholder="you@example.com" />
            </div>
            <div>
              <label htmlFor="password" className="mb-1.5 block text-[13px] font-semibold text-ink-2">Password</label>
              <input id="password" name="password" type="password" autoComplete={mode === "in" ? "current-password" : "new-password"} required minLength={6} className={field} placeholder={mode === "in" ? "Your password" : "At least 6 characters"} />
            </div>
            {error ? <p role="alert" className="rounded-xl bg-bad-soft px-3.5 py-2.5 text-[13.5px] text-bad" data-testid="login-error">{error}</p> : null}
            <button type="submit" disabled={busy != null || !hydrated} className="flex h-12 w-full items-center justify-center gap-2 rounded-full bg-accent text-[15px] font-semibold text-accent-ink transition-[transform,opacity] duration-100 hover:bg-accent-deep active:scale-[0.98] disabled:opacity-60" data-testid="login-submit">
              {busy === "form" ? "One moment" : mode === "in" ? "Sign in" : "Create account"} <ArrowRight size={16} aria-hidden />
            </button>
          </form>

          <div className="my-5 flex items-center gap-3 text-[12px] text-ink-3"><span className="h-px flex-1 bg-line" />or<span className="h-px flex-1 bg-line" /></div>

          <button type="button" onClick={() => void guest()} disabled={busy != null || !hydrated} className="flex h-12 w-full items-center justify-center gap-2 rounded-full border border-line-strong text-[15px] font-semibold transition-[transform,background-color] duration-100 hover:bg-sunken active:scale-[0.98] disabled:opacity-60" data-testid="guest">
            <UserRound size={16} aria-hidden />{busy === "guest" ? "One moment" : "Continue as guest"}
          </button>

          <p className="mt-6 text-center text-[14px] text-ink-2">
            {mode === "in" ? "New here?" : "Already have an account?"}{" "}
            <button type="button" onClick={() => { setMode(mode === "in" ? "up" : "in"); setError(null); }} className="tap font-semibold text-ink underline decoration-line-strong underline-offset-[3px]" data-testid="toggle-mode">{mode === "in" ? "Create an account" : "Sign in"}</button>
          </p>
        </div>
      </main>
    </div>
  );
}
