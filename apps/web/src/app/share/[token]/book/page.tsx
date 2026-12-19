import type { PostDetail } from "@trip/protocol";
import { planBook, postForShareToken } from "@trip/social";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { cache } from "react";
import { softly, viewer } from "@/lib/social/server";
import { loadDossier, origin } from "./bookData";
import { Sheet, bookContext } from "./BookSheets";
import { ImageAudit } from "./ImageAudit";
import { PrintButton } from "./PrintButton";
import { PrintOrders } from "./PrintOrders";
import "./book.css";

/*
 * The printed trip book: an A5 photo book of a published post, laid out by the same page plan the print quote
 * prices. Fixed 148 x 210mm pages, one per printed page, with wider inner margins for the binding and folios on
 * the outer corners. Readable by anyone who can read the post (published and visible, or its author); the author
 * of a live post can order printed copies here.
 */

export const dynamic = "force-dynamic";

const loadPost = cache(async (token: string, viewerId: string | null): Promise<PostDetail | null> => {
  if (!token || token.length > 200) return null;
  return softly("post", (db) => postForShareToken(db, token, viewerId));
});

type Params = { params: Promise<{ token: string }> };

export async function generateMetadata({ params }: Params): Promise<Metadata> {
  const { token } = await params;
  const me = await viewer();
  const post = await loadPost(token, me.user?.id ?? null);
  return { title: post ? `${post.summary.title} · the book` : "Trip book", robots: { index: false } };
}

export default async function BookPage({ params }: Params) {
  const { token } = await params;
  const me = await viewer();
  const post = await loadPost(token, me.user?.id ?? null);
  if (!post) notFound();
  const [dossier, base] = await Promise.all([loadDossier(token), origin()]);
  const plan = planBook(post);
  const ctx = bookContext(post, dossier, base, token, plan);
  const interior = plan.pages.filter((p) => p.folio != null);
  const live = post.status === "published" && Date.parse(post.visibleFrom) <= Date.now();
  return (
    <div className="tsb">
      <header className="tsb-toolbar">
        <Link href={`/share/${encodeURIComponent(token)}`} className="tsb-back">← Back to the trip</Link>
        <p className="tsb-meta">
          {post.status !== "published" ? <span className="tsb-chip">Draft preview</span> : null}
          A5 photo book · {interior.length + 2} pages
          <ImageAudit chip />
        </p>
        {post.viewer.self ? (
          <PrintOrders postId={post.id} title={post.summary.title} live={live} devTools={process.env.NODE_ENV !== "production"} />
        ) : null}
        <PrintButton className={post.viewer.self ? "tsb-btn tsb-btn-quiet" : "tsb-btn"} />
      </header>
      <main className="tsb-sheets">
        {plan.pages.map((p, i) => <Sheet key={`${p.kind}-${i}`} page={p} ctx={ctx} />)}
      </main>
    </div>
  );
}
