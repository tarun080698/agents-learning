import { DayPlan, type DayItem, type Dossier, type Moment, type PostDetail, type PostMedia } from "@trip/protocol";
import type { BookPage, BookPlan } from "@trip/social";
import { baseIndexForDay, countWords, dateSpan, dayGroups, displayUrl, routePlan, shareUrl } from "@/components/share-kit/helpers";
import { addDays } from "@/lib/format";
import { formatMoney } from "@/lib/money";
import { PROVIDER, VERIFIED, costDelta, perPerson, routeLine, spentPerPerson, travelersText } from "@/lib/social/format";
import { BookMap, DayMap, dayPins, type DayPoint } from "./BookMap";

/*
 * The book's pages, shared by the screen book and the print-ready files (interior pages with bleed, and the
 * wraparound cover). Each sheet holds a trim box: on screen it is the whole page; in print mode the page grows by
 * the bleed on every side and the trim box sits inside it, so every position below is measured from the trim.
 */

/* ------------------------------------------------------------------ words and dates */

const KIND: Record<DayItem["type"], string> = { arrival: "Arrive", departure: "Leave", transfer: "Move", activity: "See", meal: "Eat", free: "Free", anchor: "Plan" };
const MAX_STOPS = 7;

function longDate(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(`${iso.slice(0, 10)}T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" });
}

const two = (n: number): string => String(n).padStart(2, "0");
const paragraphs = (s: string): string[] => s.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);

interface DayView { index: number; title: string; summary: string; stops: DayItem[]; more: number; base: string; date: string | null; points: DayPoint[] }

function dayView(post: PostDetail, plans: Map<number, DayPlan>, index: number): DayView {
  const s = post.summary;
  const plan = plans.get(index);
  const base = s.bases.length > 0 ? s.bases[baseIndexForDay(s.bases, index)]!.name : s.destination;
  const items = plan?.items ?? [];
  const stops = items.slice(0, MAX_STOPS);
  // Numbered as listed on the day's page, so the map's pins and the list agree.
  const points = stops.flatMap((it, i) => (it.lat != null && it.lng != null && it.type !== "transfer" ? [{ lat: it.lat, lng: it.lng, label: it.title, n: i + 1, meal: it.type === "meal" }] : []));
  return {
    index, base, stops, points, more: items.length - stops.length,
    title: s.days.find((d) => d.index === index)?.title ?? plan?.title ?? `Day ${index + 1}`,
    summary: plan?.summary ?? "",
    date: plan?.date ?? (s.start ? addDays(s.start.slice(0, 10), index) : null),
  };
}

export function parseDays(dossier: Dossier | null): Map<number, DayPlan> {
  const out = new Map<number, DayPlan>();
  for (const raw of dossier?.days ?? []) {
    const r = DayPlan.safeParse(raw);
    if (r.success) out.set(r.data.index, r.data);
  }
  return out;
}


/** Everything the sheets read, from the post, its locked plan and the book's page plan. */
export function bookContext(post: PostDetail, dossier: Dossier | null, base: string, token: string, plan: BookPlan): Ctx {
  const plans = parseDays(dossier);
  const media = new Map(post.media.map((m) => [m.id, m]));
  const days = new Map(post.summary.days.map((d) => [d.index, dayView(post, plans, d.index)]));
  return { post, media, link: displayUrl(shareUrl(base, token)), days, coverSrc: (plan.coverMedia ? media.get(plan.coverMedia)?.src : null) ?? null };
}

export interface Ctx { post: PostDetail; media: Map<string, PostMedia>; link: string; days: Map<number, DayView>; coverSrc: string | null }

export function Sheet({ page, ctx }: { page: BookPage; ctx: Ctx }) {
  // Covers get their own side class: "tsb-cover" is the cover's artwork, not the sheet.
  const cls = `tsb-page ${page.side === "cover" ? "tsb-outside" : `tsb-${page.side}`} tsb-k-${page.kind}`;
  const day = page.day != null ? ctx.days.get(page.day) ?? null : null;
  const section = SECTION[page.kind] ?? (day ? `Day ${day.index + 1} · ${day.base}` : "");
  const content = (() => {
    switch (page.kind) {
      case "cover": return <Cover ctx={ctx} />;
      case "title": return <TitlePage ctx={ctx} />;
      case "glance": return <Glance ctx={ctx} moments={page.moments ?? []} />;
      case "map": return <MapPage ctx={ctx} />;
      case "day": return day ? <DayText day={day} /> : null;
      case "dayPhotos": return day ? <DayPhotos day={day} ids={page.media ?? []} moments={page.moments ?? []} ctx={ctx} /> : null;
      case "snapshots": return <Snapshots ids={page.media ?? []} ctx={ctx} />;
      case "change": return <Change ctx={ctx} />;
      case "cost": return <Cost ctx={ctx} />;
      case "notes": return <Notes />;
      case "back": return <Back ctx={ctx} />;
    }
  })();
  return (
    <section className={cls} aria-label={page.folio ? `Page ${page.folio}` : page.kind === "cover" ? "Front cover" : "Back cover"}>
      <div className="tsb-trim">
        {content}
        {page.folio != null && page.kind !== "title" ? <Folio page={page} title={ctx.post.summary.title} section={section} /> : null}
      </div>
    </section>
  );
}

const SECTION: Partial<Record<BookPage["kind"], string>> = {
  glance: "At a glance", map: "The route", snapshots: "Snapshots", change: "What I'd change", cost: "What it cost", notes: "Notes",
};

function Folio({ page, title, section }: { page: BookPage; title: string; section: string }) {
  const run = page.side === "verso" ? title : section;
  return (
    <footer className="tsb-folio">
      {page.side === "verso" ? <><b>{page.folio}</b><span>{run}</span></> : <><span>{run}</span><b>{page.folio}</b></>}
    </footer>
  );
}

/* ------------------------------------------------------------------ covers and front matter */

function routeWords(s: PostDetail["summary"]): string {
  const r = routeLine(s, 4);
  return [r.from, `${r.stops.join(" · ")}${r.more ? ` +${r.more}` : ""}`, r.back].filter(Boolean).join("  →  ");
}

export function Cover({ ctx }: { ctx: Ctx }) {
  const s = ctx.post.summary;
  const dates = dateSpan(s.start, s.end);
  if (!ctx.coverSrc) {
    return (
      <div className="tsb-cover tsb-cover-plain">
        <p className="tsb-brand">Trip Studio</p>
        <div className="tsb-cover-map"><BookMap id="cover" summary={s} width={120} height={104} /></div>
        <div className="tsb-cover-words">
          <h1 className="tsb-cover-title">{s.title}</h1>
          <p className="tsb-cover-line">{dates}</p>
          <p className="tsb-cover-line">{routeWords(s)}</p>
          <p className="tsb-cover-by">by {ctx.post.author.name}</p>
        </div>
      </div>
    );
  }
  return (
    <div className="tsb-cover">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img className="tsb-cover-img" src={ctx.coverSrc} alt="" />
      <div className="tsb-cover-shade" />
      <p className="tsb-brand tsb-on-photo">Trip Studio</p>
      <div className="tsb-cover-words tsb-on-photo">
        <h1 className="tsb-cover-title">{s.title}</h1>
        <p className="tsb-cover-line">{dates}</p>
        <p className="tsb-cover-line">{routeWords(s)}</p>
        <p className="tsb-cover-by">by {ctx.post.author.name}</p>
      </div>
    </div>
  );
}

function TitlePage({ ctx }: { ctx: Ctx }) {
  const { post } = ctx;
  const s = post.summary;
  const caption = post.caption.trim();
  return (
    <div className="tsb-body tsb-title">
      <p className="tsb-eyebrow">A trip by</p>
      <p className="tsb-title-author">{post.author.name}</p>
      <h1 className="tsb-title-name">{s.title}</h1>
      <p className="tsb-title-sub">{[s.destination, s.country].filter((x, i, a) => x && a.indexOf(x) === i).join(", ")}</p>
      <p className="tsb-mono">{[dateSpan(s.start, s.end), countWords(s.nights, "night"), travelersText(s)].filter(Boolean).join("  ·  ")}</p>
      <hr className="tsb-rule" />
      {caption ? <blockquote className="tsb-epigraph">{caption.length > 420 ? `${caption.slice(0, 417).trimEnd()}…` : caption}</blockquote> : null}
      <p className="tsb-imprint">Planned in Trip Studio{post.verified !== "planned" ? ` · ${VERIFIED[post.verified].label}` : ""}</p>
    </div>
  );
}

function Glance({ ctx, moments }: { ctx: Ctx; moments: Moment[] }) {
  const { post } = ctx;
  const s = post.summary;
  const route = routePlan(s);
  const pp = perPerson(s);
  const stats = ([
    ["Nights", String(s.nights)],
    ["Places", String(Math.max(1, s.bases.length))],
    ["Traveled", route.km > 0 ? `${route.km.toLocaleString("en-US")} km` : null],
    ["Travelers", travelersText(s)],
    ["Pace", s.pace ? s.pace[0]!.toUpperCase() + s.pace.slice(1) : null],
    ["Per person", pp],
  ] as [string, string | null][]).filter((x): x is [string, string] => x[1] != null);
  const groups = dayGroups(s).filter((g) => g.base);
  return (
    <div className="tsb-body tsb-glance">
      <p className="tsb-eyebrow">At a glance</p>
      <h2 className="tsb-h2">{s.destination}</h2>
      <dl className="tsb-stats">
        {stats.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}
      </dl>
      {s.highlights.length > 0 ? (
        <>
          <h3 className="tsb-h3">Highlights</h3>
          <ul className="tsb-highlights">{s.highlights.slice(0, 6).map((h) => <li key={h}>{h}</li>)}</ul>
        </>
      ) : null}
      {groups.length > 1 ? (
        <>
          <h3 className="tsb-h3">Where the nights went</h3>
          <ol className="tsb-nights">
            {groups.map((g, i) => {
              const first = g.days[0]!.index + 1, last = g.days[g.days.length - 1]!.index + 1;
              return <li key={`${g.base}-${i}`}><b>{g.base}</b><span>{first === last ? `Day ${first}` : `Days ${first}–${last}`}</span><span>{g.nights > 0 ? countWords(g.nights, "night").toLowerCase() : "day trip"}</span></li>;
            })}
          </ol>
        </>
      ) : null}
      {moments.slice(0, 2).map((m) => <MomentQuote key={m.title} m={m} />)}
      <p className="tsb-small">
        {VERIFIED[post.verified].note}
        {post.lineage ? ` Adapted from “${post.lineage.title}”${post.lineage.handle ? ` by @${post.lineage.handle}` : ""}.` : ""}
      </p>
    </div>
  );
}

function MapPage({ ctx }: { ctx: Ctx }) {
  const s = ctx.post.summary;
  const route = routePlan(s);
  const bases = route.stops.filter((x) => x.kind === "base");
  const seen = new Set<number>();
  const legend = bases.filter((b) => (b.n != null && !seen.has(b.n) ? (seen.add(b.n), true) : false));
  return (
    <div className="tsb-body tsb-mappage">
      <p className="tsb-eyebrow">The route</p>
      <h2 className="tsb-h2">{legend.length > 1 ? `${countWords(legend.length, "stop")}, ${route.km.toLocaleString("en-US")} km` : s.destination}</h2>
      <div className="tsb-map"><BookMap id="route" summary={s} width={116} height={118} /></div>
      <ol className="tsb-legend">
        {legend.map((b) => (
          <li key={b.n}><span className="tsb-pin">{b.n}</span><b>{b.name}</b><span>{b.nights > 0 ? countWords(b.nights, "night").toLowerCase() : "passing through"}</span></li>
        ))}
      </ol>
      {route.away ? <p className="tsb-small">From and back to {route.away.code}{route.away.km ? `, ${route.away.km.toLocaleString("en-US")} km each way` : ""}.</p> : null}
    </div>
  );
}

/* ------------------------------------------------------------------ the days */

function DayText({ day }: { day: DayView }) {
  const { stops, more } = day;
  return (
    <div className="tsb-body tsb-day">
      <div className="tsb-dayhead">
        <span className="tsb-daynum">{two(day.index + 1)}</span>
        <div>
          <p className="tsb-eyebrow">Day {day.index + 1}{day.date ? ` · ${longDate(day.date)}` : ""}</p>
          <p className="tsb-mono tsb-base">{day.base}</p>
        </div>
      </div>
      <h2 className="tsb-daytitle">{day.title}</h2>
      {day.summary ? <p className="tsb-daysum">{day.summary}</p> : null}
      {stops.length > 0 ? (
        <ol className="tsb-stops">
          {stops.map((it, i) => (
            <li key={it.id}>
              <time>{it.start}</time>
              <span className="tsb-n">{i + 1}</span>
              <div>
                <span className="tsb-kind">{KIND[it.type]}</span>
                <p className="tsb-stop">{it.title}</p>
                {it.description || it.note ? <p className="tsb-stopnote">{it.description || it.note}</p> : null}
              </div>
            </li>
          ))}
          {more > 0 ? <li className="tsb-more"><time /><span /><div>and {more} more</div></li> : null}
        </ol>
      ) : <Lines />}
    </div>
  );
}

function Photo({ m, className }: { m: PostMedia; className?: string }) {
  const src = m.kind === "embed" ? m.embed?.thumbnail ?? null : m.src;
  if (!src) return null;
  return (
    <figure className={`tsb-ph${m.provider === "youtube" ? " tsb-ph-yt" : ""} ${className ?? ""}`}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={src} alt={m.alt} />
      {m.kind === "embed" && m.provider ? <figcaption className="tsb-credit">{PROVIDER[m.provider]}{m.embed?.author ? ` · ${m.embed.author}` : ""}</figcaption> : null}
    </figure>
  );
}

function MomentQuote({ m, large }: { m: Moment; large?: boolean }) {
  return (
    <blockquote className={`tsb-moment${large ? " tsb-moment-lg" : ""}`}>
      <p className="tsb-moment-title">{m.title}</p>
      {m.note ? <p className="tsb-moment-note">{m.note}</p> : null}
    </blockquote>
  );
}

function DayPhotos({ day, ids, moments, ctx }: { day: DayView; ids: string[]; moments: Moment[]; ctx: Ctx }) {
  const photos = ids.map((id) => ctx.media.get(id)).filter((m): m is PostMedia => Boolean(m));
  if (photos.length === 1) {
    return (
      <>
        <Photo m={photos[0]!} className={moments.length > 0 ? "tsb-bleed" : "tsb-bleed tsb-bleed-tall"} />
        <div className={`tsb-body tsb-under-bleed${moments.length > 0 ? "" : " tsb-under-tall"}`}>
          {moments.length > 0 ? moments.slice(0, 2).map((m) => <MomentQuote key={m.title} m={m} />) : <Caption day={day} m={photos[0]!} />}
        </div>
      </>
    );
  }
  if (photos.length > 1) {
    return (
      <div className="tsb-body tsb-photopage">
        <div className={`tsb-grid tsb-grid-${photos.length}`}>{photos.map((m) => <Photo key={m.id} m={m} />)}</div>
        {moments.slice(0, 1).map((m) => <MomentQuote key={m.title} m={m} />)}
      </div>
    );
  }
  // No photos: the day on a small map, with the author's moments, or a ruled page to write on.
  const mapped = dayPins(day.points).length >= 2;
  return (
    <div className="tsb-body tsb-photopage">
      {mapped ? (
        <>
          <p className="tsb-eyebrow">Day {day.index + 1} on the map</p>
          <div className="tsb-daymap"><DayMap points={day.points} width={116} height={moments.length > 0 ? 100 : 128} /></div>
        </>
      ) : null}
      {moments.length > 0 ? moments.slice(0, 2).map((m) => <MomentQuote key={m.title} m={m} large={!mapped} />) : null}
      {!mapped && moments.length === 0 ? <><p className="tsb-eyebrow">Notes from day {day.index + 1}</p><Lines /></> : null}
      {mapped && moments.length === 0 ? <Lines /> : null}
    </div>
  );
}

function Caption({ day, m }: { day: DayView; m: PostMedia }) {
  return (
    <div className="tsb-caption">
      <p className="tsb-eyebrow">Day {day.index + 1} · {day.base}</p>
      {m.alt ? <p className="tsb-caption-text">{m.alt}</p> : <p className="tsb-caption-text">{day.title}</p>}
    </div>
  );
}

function Snapshots({ ids, ctx }: { ids: string[]; ctx: Ctx }) {
  const photos = ids.map((id) => ctx.media.get(id)).filter((m): m is PostMedia => Boolean(m));
  return (
    <div className="tsb-body tsb-photopage">
      <p className="tsb-eyebrow">Snapshots</p>
      <div className={`tsb-grid tsb-grid-${photos.length}`}>{photos.map((m) => <Photo key={m.id} m={m} />)}</div>
    </div>
  );
}

/* ------------------------------------------------------------------ back matter */

function Change({ ctx }: { ctx: Ctx }) {
  const paras = paragraphs(ctx.post.changeNotes);
  return (
    <div className="tsb-body tsb-change">
      <p className="tsb-eyebrow">Looking back</p>
      <h2 className="tsb-h1">What I&rsquo;d change</h2>
      <div className="tsb-prose">{paras.map((p, i) => <p key={i}>{p}</p>)}</div>
      <p className="tsb-sign">— {ctx.post.author.name}</p>
    </div>
  );
}

function Cost({ ctx }: { ctx: Ctx }) {
  const { post } = ctx;
  const s = post.summary;
  const c = s.cost;
  const pp = perPerson(s);
  const spent = spentPerPerson(s);
  const delta = spent && c.spentPerPerson != null ? costDelta(c.perPerson, c.spentPerPerson, c.currency) : null;
  const lines = post.spend.filter((l) => l.amount > 0);
  const logged = lines.reduce((a, l) => a + l.amount, 0);
  return (
    <div className="tsb-body tsb-cost">
      <p className="tsb-eyebrow">The numbers</p>
      <h2 className="tsb-h1">What it cost</h2>
      <div className="tsb-figures">
        <div>
          <p className="tsb-figure">{pp ?? "—"}</p>
          <p className="tsb-mono">Per person, as planned</p>
        </div>
        {spent ? (
          <div>
            <p className="tsb-figure">{spent}</p>
            <p className="tsb-mono">Per person, as spent{delta ? <> · <span className={`tsb-delta tsb-${delta.tone}`}>{delta.text}</span></> : null}</p>
          </div>
        ) : null}
      </div>
      <p className="tsb-costline">{formatMoney(c.total, c.currency)} for the whole trip · {travelersText(s).toLowerCase()} · {countWords(s.nights, "night").toLowerCase()}</p>
      {lines.length > 0 ? (
        <>
          <h3 className="tsb-h3">Where the money went</h3>
          <table className="tsb-table">
            <tbody>
              {lines.map((l, i) => <tr key={`${l.label}-${i}`}><th scope="row">{l.label}</th><td>{formatMoney(l.amount, c.currency)}</td></tr>)}
              <tr className="tsb-total"><th scope="row">Logged</th><td>{formatMoney(logged, c.currency)}</td></tr>
            </tbody>
          </table>
        </>
      ) : null}
      <p className="tsb-small">
        Planned prices are what the trip cost when it was planned; a copy is priced again for its own dates.
        {c.unpriced > 0 ? ` ${countWords(c.unpriced, "item")} had no price, so the plan leaves ${c.unpriced === 1 ? "it" : "them"} out.` : ""}
      </p>
    </div>
  );
}

/** Ruled lines filling the rest of the page, drawn as elements: gradients tile unevenly in Chrome's PDF output. */
function Lines() {
  return <div className="tsb-lines" aria-hidden>{Array.from({ length: 26 }, (_, i) => <i key={i} />)}</div>;
}

function Notes() {
  return (
    <div className="tsb-body tsb-notes">
      <p className="tsb-eyebrow">Notes</p>
      <Lines />
    </div>
  );
}

export function Back({ ctx }: { ctx: Ctx }) {
  const s = ctx.post.summary;
  return (
    <div className="tsb-backcover">
      <p className="tsb-brand">Trip Studio</p>
      <div className="tsb-back-words">
        <p className="tsb-back-big">Take this trip.</p>
        <p className="tsb-back-text">Every stop, stay and price in this book is a real plan. Open it, change the dates and who is going, and it is checked again for you.</p>
        <p className="tsb-back-link">{ctx.link}</p>
      </div>
      <p className="tsb-back-foot">{s.title} · {ctx.post.author.name}</p>
    </div>
  );
}

