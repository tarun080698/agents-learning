import { OG_CASES } from "./fixture";

export const metadata = { title: "Link previews" };

/** Every link-preview layout at once, drawn by the same renderer the real routes use. */
export default function Page() {
  return (
    <main className="mx-auto max-w-[1280px] px-6 py-10">
      <h1 className="font-display text-[40px] leading-none">Link previews</h1>
      <p className="mt-2 text-[15px] text-ink-2">1200 × 630, fixture data. The live cards are at /share/&lt;token&gt;/opengraph-image, /u/&lt;handle&gt;/opengraph-image and /join/&lt;token&gt;/opengraph-image.</p>
      <div className="mt-8 grid gap-8 md:grid-cols-2">
        {Object.keys(OG_CASES).map((k) => (
          <figure key={k} className="m-0">
            {/* eslint-disable-next-line @next/next/no-img-element -- the card is the subject, at its own size */}
            <img src={`/dev/og/${k}`} alt={`Link preview: ${k}`} width={1200} height={630} className="h-auto w-full rounded-xl border border-line" data-testid={`og-${k}`} />
            <figcaption className="mt-2 font-mono text-[12px] uppercase tracking-wider text-ink-3">{k}</figcaption>
          </figure>
        ))}
      </div>
    </main>
  );
}
