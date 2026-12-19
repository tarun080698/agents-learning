"use client";

import type { PostDetail, Question } from "@trip/protocol";
import { EyeOff, MapPin, MessageCircleQuestion, Send } from "lucide-react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { cn } from "@/lib/cn";
import { relativeTime } from "@/lib/format";
import { answerQuestion, askQuestion, fetchQuestions, hideQuestion } from "@/lib/social/api";
import { Button } from "../ui/Button";
import { useToast } from "../ui/Toast";
import { Avatar, Byline } from "./Bits";

function AnswerBox({ q, onAnswered, onHidden }: { q: Question; onAnswered: (q: Question) => void; onHidden: () => void }) {
  const toast = useToast();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState<"answer" | "hide" | null>(null);
  const send = async () => {
    const v = text.trim();
    if (!v) return;
    setBusy("answer");
    const res = await answerQuestion(q.id, v);
    setBusy(null);
    if (res.ok) { onAnswered(res.data); toast.ok("Answered. The planner will remember it too."); } else toast.error(res.error);
  };
  const hide = async () => {
    setBusy("hide");
    const res = await hideQuestion(q.id);
    setBusy(null);
    if (res.ok) onHidden(); else toast.error(res.error);
  };
  return (
    <form className="mt-3 rounded-2xl border border-line-strong bg-paper/60 p-2 focus-within:border-ink" onSubmit={(e) => { e.preventDefault(); void send(); }}>
      <label className="sr-only" htmlFor={`a-${q.id}`}>Your answer</label>
      <textarea id={`a-${q.id}`} value={text} onChange={(e) => setText(e.target.value.slice(0, 1000))} rows={2} placeholder="Your answer. It also becomes a note the planner reads for this place." className="w-full resize-none bg-transparent px-2 py-1.5 text-[14.5px] leading-snug outline-none" />
      <div className="flex items-center justify-between gap-2">
        <button type="button" onClick={() => void hide()} disabled={busy != null} className="inline-flex h-11 items-center gap-1.5 rounded-full px-3 text-[13px] font-semibold text-ink-3 hover:bg-sunken hover:text-ink disabled:opacity-45 desk:h-9"><EyeOff size={14} aria-hidden />Hide</button>
        <Button type="submit" size="sm" variant="solid" disabled={!text.trim() || busy != null} icon={<Send size={13} />} className="max-desk:h-11">{busy === "answer" ? "Sending…" : "Answer"}</Button>
      </div>
    </form>
  );
}

/**
 * "Ask the traveler": questions about the trip, answered by the person who went. Answers stay on the page and
 * reach the planner as notes about the place.
 */
export function Questions({ post, signedIn }: { post: Pick<PostDetail, "id" | "author" | "summary" | "viewer">; signedIn: boolean }) {
  const toast = useToast();
  const still = useReducedMotion();
  const pathname = usePathname();
  const [list, setList] = useState<Question[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [text, setText] = useState("");
  const [place, setPlace] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const [sent, setSent] = useState("");
  const author = post.viewer.self;
  const places = [...new Set(post.summary.bases.map((b) => b.name))].slice(0, 5);

  useEffect(() => { void fetchQuestions(post.id).then((r) => { if (r.ok) setList(r.data.questions); else { setList([]); setError(r.status === 404 ? null : r.error); } }); }, [post.id]);

  const ask = async () => {
    const body = text.trim();
    if (body.length < 3 || busy) return;
    setBusy(true);
    setRefusal(null);
    setSent("");
    const res = await askQuestion(post.id, body, place);
    setBusy(false);
    if (!res.ok) { if (res.code === "guest" || res.status === 403) setRefusal(res.error); else toast.error(res.error); return; }
    setList((l) => [res.data, ...(l ?? [])]);
    setSent(`Your question for ${post.author.name} was sent.`);
    setText("");
    setPlace(null);
  };

  const first = post.author.name.split(" ")[0] ?? post.author.name;
  return (
    <section aria-labelledby="qa-h" className="scroll-mt-6" id="ask" data-testid="questions">
      <div className="mb-4 flex items-end justify-between gap-3">
        <div>
          <p className="eyebrow mb-1.5">Ask the traveler</p>
          <h2 id="qa-h" className="font-display text-[34px] leading-[1.02] desk:text-[42px]">{author ? "Questions about your trip" : `Something to ask ${first}?`}</h2>
        </div>
        {list && list.length > 0 ? <span className="shrink-0 text-[13px] text-ink-3 tnum">{list.length} {list.length === 1 ? "question" : "questions"}</span> : null}
      </div>

      {!author ? (
        signedIn ? (
          <form className="rounded-[22px] border border-line-strong bg-surface p-3 shadow-card focus-within:border-ink" onSubmit={(e) => { e.preventDefault(); void ask(); }} data-testid="ask-form">
            <label htmlFor="ask-body" className="sr-only">Your question for {post.author.name}</label>
            <textarea id="ask-body" value={text} onChange={(e) => setText(e.target.value.slice(0, 500))} rows={2} placeholder={`Was the riverside hotel noisy? Is day 3 too much with kids?`} className="w-full resize-none bg-transparent px-1.5 py-1 text-[15px] leading-snug outline-none" />
            {places.length > 1 ? (
              <div className="mt-1 flex flex-wrap items-center gap-1.5" role="radiogroup" aria-label="About which place (optional)">
                <MapPin size={13} className="text-ink-3" aria-hidden />
                {places.map((p) => (
                  <button key={p} type="button" role="radio" aria-checked={place === p} onClick={() => setPlace(place === p ? null : p)} className={cn("tap inline-flex h-7 items-center rounded-full border px-2.5 text-[12.5px] font-medium", place === p ? "border-ink bg-ink text-paper" : "border-line-strong text-ink-2 hover:border-ink")}>{p}</button>
                ))}
              </div>
            ) : null}
            {refusal ? <p className="mt-2 text-[13px] text-bad" role="alert">{refusal} <Link href="/login" className="font-semibold underline underline-offset-2">Create an account</Link></p> : null}
            <div className="mt-2 flex items-center justify-between gap-3">
              <p className="text-[12px] leading-snug text-ink-3">Public, with your name. {first} gets a notification.</p>
              <Button type="submit" variant="solid" size="sm" disabled={text.trim().length < 3 || busy} icon={<Send size={13} />} className="shrink-0 max-desk:h-11">{busy ? "Sending…" : "Ask"}</Button>
            </div>
          </form>
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-[22px] border border-dashed border-line-strong px-4 py-3.5">
            <p className="text-[14px] text-ink-2">Sign in to ask {first} about this trip.</p>
            <Link href={`/login?next=${encodeURIComponent(`${pathname ?? "/timeline"}#ask`)}`} className="inline-flex h-11 items-center rounded-full bg-ink px-4 text-[13.5px] font-semibold text-paper desk:h-9">Sign in</Link>
          </div>
        )
      ) : null}

      {/* the one thing worth announcing is that your own question went out; the list itself is not a live region */}
      <p className="sr-only" role="status" data-testid="ask-status">{sent}</p>
      <div className="mt-5">
        {list == null ? <div className="space-y-3">{[0, 1].map((i) => <div key={i} className="flex gap-3"><div className="skeleton size-9 shrink-0 rounded-full" /><div className="flex-1 space-y-2 pt-1"><div className="skeleton h-3 w-40 rounded-full" /><div className="skeleton h-3 w-full max-w-[420px] rounded-full" /></div></div>)}</div> : null}
        {error ? <p className="text-[14px] text-ink-2" role="alert">{error}</p> : null}
        {list && list.length === 0 && !error ? (
          <p className="flex items-start gap-2 text-[14px] leading-relaxed text-ink-3">
            <MessageCircleQuestion size={16} className="mt-0.5 shrink-0" aria-hidden />
            {author ? "No questions yet. When readers ask, you will get a notification, and your answers help the planner too." : `No questions yet. Ask about a hotel, a day or the cost, and ${first} will see it.`}
          </p>
        ) : null}
        <ul className="divide-y divide-line">
          <AnimatePresence initial={false}>
            {(list ?? []).map((q) => (
              <motion.li key={q.id} layout initial={{ opacity: 0, y: -8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, height: 0 }} transition={still ? { duration: 0 } : undefined} className="py-4 first:pt-1">
                <div className="flex gap-3">
                  <Avatar person={q.asker} size={34} />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-x-2 text-[13px]"><Byline person={q.asker} /><span className="text-ink-3" suppressHydrationWarning>· {relativeTime(q.createdAt)}</span></div>
                    <p className="mt-1 whitespace-pre-line text-[15px] leading-relaxed">{q.body}</p>
                    {q.place ? <span className="mt-1.5 inline-flex items-center gap-1 rounded-full bg-sunken px-2.5 py-0.5 text-[12px] text-ink-2"><MapPin size={11} aria-hidden />{q.place}</span> : null}
                    {q.answer ? (
                      <div className="mt-3 flex gap-2.5 rounded-2xl bg-sunken/70 p-3">
                        <Avatar person={post.author} size={26} />
                        <div className="min-w-0">
                          <p className="text-[12.5px] font-semibold">{post.author.name} <span className="font-normal text-ink-3">answered</span></p>
                          <p className="mt-0.5 whitespace-pre-line text-[14.5px] leading-relaxed text-ink">{q.answer}</p>
                        </div>
                      </div>
                    ) : author ? (
                      <AnswerBox q={q} onAnswered={(a) => setList((l) => (l ?? []).map((x) => (x.id === a.id ? a : x)))} onHidden={() => setList((l) => (l ?? []).filter((x) => x.id !== q.id))} />
                    ) : (
                      <p className="mt-2 text-[12.5px] text-ink-3">Waiting for {first} to answer.</p>
                    )}
                  </div>
                </div>
              </motion.li>
            ))}
          </AnimatePresence>
        </ul>
      </div>
    </section>
  );
}
