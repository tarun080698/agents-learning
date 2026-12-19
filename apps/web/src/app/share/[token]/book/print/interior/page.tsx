import { MIN_PRINT_PAGES, gutterMm, planBook } from "@trip/social";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import type { CSSProperties } from "react";
import { ImageAudit } from "../../ImageAudit";
import { Sheet, bookContext } from "../../BookSheets";
import { renderTarget } from "../target";
import "../../book.css";

/*
 * The interior file for the printer: every page from the title page to the last note page, each trim plus
 * 3.175mm bleed, padded with note pages to the printer's minimum. The worker checks `data-pages` against the
 * pages the order was priced for before it prints the PDF.
 */

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Book interior", robots: { index: false, follow: false } };

type Props = { params: Promise<{ token: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> };

export default async function InteriorFile({ params, searchParams }: Props) {
  const [{ token }, search] = await Promise.all([params, searchParams]);
  const t = await renderTarget(token, search);
  if (!t) notFound();
  const plan = planBook(t.post, { minPages: MIN_PRINT_PAGES });
  const ctx = bookContext(t.post, t.dossier, t.base, token, plan);
  const interior = plan.pages.filter((p) => p.folio != null);
  // Lulu's recommended inside margin grows with the page count; ours is never less than the screen book's 18mm.
  const style = { "--in": `${Math.max(18, gutterMm(interior.length))}mm` } as CSSProperties;
  return (
    <div className="tsb tsb-print" data-print="interior" data-pages={interior.length} data-expected={t.billedPages} style={style}>
      <ImageAudit />
      <main className="tsb-sheets">
        {interior.map((p, i) => <Sheet key={`${p.kind}-${i}`} page={p} ctx={ctx} />)}
      </main>
    </div>
  );
}
