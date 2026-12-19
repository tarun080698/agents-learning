import { coverSize, planBook } from "@trip/social";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import type { CSSProperties } from "react";
import { ImageAudit } from "../../ImageAudit";
import { Back, Cover, bookContext } from "../../BookSheets";
import { renderTarget } from "../target";
import "../../book.css";

/*
 * The wraparound cover file for the printer: back cover, spine and front cover on one sheet, sized by coverSize()
 * from the page count the order was priced for (Lulu's spine formula). Bleed runs off the outer edges only.
 */

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Book cover", robots: { index: false, follow: false } };

type Props = { params: Promise<{ token: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> };

export default async function CoverFile({ params, searchParams }: Props) {
  const [{ token }, search] = await Promise.all([params, searchParams]);
  const t = await renderTarget(token, search);
  if (!t) notFound();
  const plan = planBook(t.post);
  const ctx = bookContext(t.post, t.dossier, t.base, token, plan);
  const size = coverSize(t.billedPages);
  // Spine words: as large as fits with Lulu's 3.175mm clearance each side, and never above 9pt.
  const spineFontMm = Math.min(3.2, (size.spineMm - 2 * 3.175) * 0.8);
  const style = { "--spine": `${size.spineMm}mm` } as CSSProperties;
  return (
    <div className="tsb tsb-print" data-print="cover" data-width-mm={size.widthMm} data-height-mm={size.heightMm} style={style}>
      <ImageAudit />
      <style>{`@page tscover { size: ${size.widthMm}mm ${size.heightMm}mm; margin: 0; }`}</style>
      <main className="tsb-sheets">
        <section className="tsb-spread" aria-label="Cover: back, spine and front" style={{ width: `${size.widthMm}mm`, height: `${size.heightMm}mm` }}>
          <div className="tsb-panel tsb-panel-back"><Back ctx={ctx} /></div>
          <div className={`tsb-spine${ctx.coverSrc ? "" : " tsb-spine-plain"}`}>
            {size.spineText && spineFontMm >= 1.8 ? <p style={{ fontSize: `${spineFontMm.toFixed(2)}mm` }}>{t.post.summary.title} · {t.post.author.name}</p> : null}
          </div>
          <div className="tsb-panel tsb-panel-front"><Cover ctx={ctx} /></div>
        </section>
      </main>
    </div>
  );
}
