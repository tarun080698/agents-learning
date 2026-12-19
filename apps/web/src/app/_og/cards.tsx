import type { VerifiedLevel } from "@trip/protocol";
import type { ReactNode } from "react";
import { VERIFIED_LABEL } from "@/components/share-kit/helpers";
import { Arrow, C, DemoPill, Eyebrow, INFO, Layer, Mark, ON_PHOTO, Paper, RouteLine, Stamp, Stats, Tick, Wordmark, Words, words } from "./brand";
import { FACE } from "./fonts";
import { OG_H, OG_W, initialsOf, titleSize, type CardData, type InviteCardData, type PlaceCardData, type PlainCardData, type ProfileCardData, type TripCardData } from "./text";

/*
 * The five link-preview layouts, 1200 × 630. Content stays inside 64 px of the edges: chat apps crop the corners
 * round, and X shows the middle of the card at a slightly different ratio.
 */

const MX = 64;

function Header({ right, color = C.ink, sun = C.accent }: { right?: ReactNode; color?: string; sun?: string }) {
  return (
    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", height: 48 }}>
      <Wordmark size={30} color={color} sun={sun} />
      <div style={{ display: "flex", alignItems: "center" }}>{right}</div>
    </div>
  );
}

function Byline({ handle, tick, color, handleColor, tickColor }: { handle: string; tick: TripCardData["author"]["tick"]; color: string; handleColor: string; tickColor?: string }) {
  return (
    <div style={{ display: "flex", alignItems: "center" }}>
      <Eyebrow size={18} color={color}>A trip by</Eyebrow>
      <div style={{ marginLeft: 12, fontFamily: FACE.text, fontWeight: 600, fontSize: 24, lineHeight: 1.1, color: handleColor }}>{`@${handle}`}</div>
      {tick ? <div style={{ display: "flex", marginLeft: 8 }}><Tick tick={tick} size={24} color={tickColor} /></div> : null}
    </div>
  );
}

/* ------------------------------------------------------------------ trip */

function TripOnPaper({ d }: { d: TripCardData }) {
  const size = titleSize(d.title, { width: 760, lines: 2, max: 96, min: 58 });
  return (
    <Paper>
      <Layer style={{ padding: `52px ${MX}px 44px` }}>
        <Header right={<>{d.demo ? <DemoPill /> : null}{d.dates ? <Eyebrow style={{ marginLeft: 18 }}>{d.dates}</Eyebrow> : null}</>} />
        <div style={{ display: "flex", flex: 1 }}>
          <div style={{ display: "flex", flexDirection: "column", justifyContent: "center", width: 780, paddingBottom: 18 }}>
            <Byline handle={d.author.handle} tick={d.author.tick} color={C.ink3} handleColor={C.ink} />
            <div style={{ display: "block", lineClamp: 2, marginTop: 16, fontFamily: FACE.display, fontSize: size, lineHeight: 1.0, letterSpacing: "-0.01em", color: C.ink }}>{d.title}</div>
            <div style={{ display: "flex", marginTop: 22 }}><RouteLine route={d.route} size={28} /></div>
          </div>
          <div style={{ display: "flex", flex: 1, alignItems: "center", justifyContent: "center", paddingTop: 8 }}>
            <Stamp level={d.verified} r={112} />
          </div>
        </div>
        <div style={{ display: "flex", alignItems: "flex-end", justifyContent: "space-between", borderTop: `2px dashed ${C.lineStrong}`, paddingTop: 24 }}>
          <Stats stats={d.stats} size={50} />
          <div style={{ display: "flex", alignItems: "center", marginBottom: 6 }}>
            <div style={{ fontFamily: FACE.text, fontWeight: 600, fontSize: 24, color: C.ink, marginRight: 12 }}>Copy this trip</div>
            <Arrow size={26} color={C.ink} />
          </div>
        </div>
      </Layer>
    </Paper>
  );
}

function TripOnPhoto({ d, photo }: { d: TripCardData; photo: string }) {
  const inset = 22;
  const fw = OG_W - inset * 2;
  const fh = OG_H - inset * 2;
  const size = titleSize(d.title, { width: 800, lines: 2, max: 86, min: 54 });
  return (
    <Paper grain={0.45}>
      <div style={{ position: "absolute", left: inset, top: inset, width: fw, height: fh, display: "flex", borderRadius: 20, overflow: "hidden", border: `1px solid ${C.lineStrong}` }}>
        {/* eslint-disable-next-line @next/next/no-img-element -- the image renderer has no next/image */}
        <img src={photo} width={fw} height={fh} alt="" style={{ position: "absolute", left: 0, top: 0, width: fw, height: fh, objectFit: "cover" }} />
        <div style={{ position: "absolute", left: 0, top: 0, width: fw, height: fh, backgroundImage: "linear-gradient(180deg, rgba(16,14,12,0.5) 0%, rgba(16,14,12,0.06) 24%, rgba(16,14,12,0.3) 46%, rgba(16,14,12,0.9) 100%)" }} />
        <div style={{ position: "absolute", left: 0, top: 0, width: fw, height: fh, display: "flex", flexDirection: "column", padding: "28px 42px 34px" }}>
          <Header color={ON_PHOTO.fg} right={<>{d.demo ? <DemoPill /> : null}{d.dates ? <Eyebrow color={ON_PHOTO.fg2} style={{ marginLeft: 18 }}>{d.dates}</Eyebrow> : null}</>} />
          <div style={{ display: "flex", flex: 1 }} />
          <Byline handle={d.author.handle} tick={d.author.tick} color={ON_PHOTO.fg2} handleColor={ON_PHOTO.fg} tickColor={ON_PHOTO.fg} />
          <div style={{ display: "block", lineClamp: 2, width: 820, marginTop: 12, fontFamily: FACE.display, fontSize: size, lineHeight: 1.0, letterSpacing: "-0.01em", color: ON_PHOTO.fg }}>{d.title}</div>
          <div style={{ display: "flex", marginTop: 18 }}><RouteLine route={d.route} size={26} color={ON_PHOTO.fg} nights={ON_PHOTO.accent} arrow={ON_PHOTO.fg2} /></div>
          <div style={{ display: "flex", alignItems: "flex-end", justifyContent: "space-between", marginTop: 22, paddingTop: 20, borderTop: `1.5px solid ${ON_PHOTO.rule}` }}>
            <Stats stats={d.stats} size={44} color={ON_PHOTO.fg} label={ON_PHOTO.fg2} rule={ON_PHOTO.rule} />
            <div style={{ display: "flex", alignItems: "center", marginBottom: 4 }}>
              <div style={{ fontFamily: FACE.text, fontWeight: 600, fontSize: 23, color: ON_PHOTO.fg, marginRight: 12 }}>Copy this trip</div>
              <Arrow size={24} color={ON_PHOTO.fg} />
            </div>
          </div>
        </div>
      </div>
      <div style={{ position: "absolute", right: 70, top: 116, display: "flex" }}>
        <Stamp level={d.verified} r={90} backing={C.paper} rotate={-10} />
      </div>
    </Paper>
  );
}

/* ------------------------------------------------------------------ plain */

function Plain({ d }: { d: PlainCardData }) {
  const size = titleSize(d.title, { width: 690, lines: 2, max: 88, min: 54 });
  return (
    <Paper>
      {/* The mark, large and cropped off the right edge: the sun on the horizon. */}
      <div style={{ position: "absolute", left: 890, top: 92, width: 290, height: 290, borderRadius: 145, backgroundColor: C.accent }} />
      <div style={{ position: "absolute", left: 830, top: 408, width: 480, height: 10, borderRadius: 5, backgroundColor: C.ink }} />
      <div style={{ position: "absolute", left: 910, top: 452, width: 400, height: 10, borderRadius: 5, backgroundColor: C.ink, opacity: 0.45 }} />
      <Layer style={{ padding: `56px ${MX + 8}px 60px` }}>
        <Wordmark size={34} />
        <div style={{ display: "flex", flex: 1 }} />
        <Eyebrow size={19} color={C.accent}>{d.eyebrow}</Eyebrow>
        <div style={{ display: "block", lineClamp: 2, width: 700, marginTop: 18, fontFamily: FACE.display, fontSize: size, lineHeight: 1.0, letterSpacing: "-0.01em" }}>{d.title}</div>
        <div style={{ display: "flex", width: 660, marginTop: 20, fontFamily: FACE.text, fontSize: 25, lineHeight: 1.35, color: C.ink2 }}>{d.line}</div>
      </Layer>
    </Paper>
  );
}

/* ------------------------------------------------------------------ profile */

function ListPanel({ label, rows, width, lead = 52 }: { label: string; rows: { lead: ReactNode; title: string; note: string }[]; width: number; lead?: number }) {
  const inner = width - 60;
  return (
    <div style={{ display: "flex", flexDirection: "column", width, backgroundColor: C.surface, border: `1.5px solid ${C.line}`, borderRadius: 22, padding: "24px 30px 14px", boxShadow: "0 1px 0 rgba(27,25,21,0.04), 0 14px 34px rgba(27,25,21,0.07)" }}>
      <Eyebrow size={16} color={C.accent}>{label}</Eyebrow>
      {rows.map((r, i) => (
        <div key={i} style={{ display: "flex", alignItems: "center", padding: "16px 0", borderTop: i === 0 ? "none" : `1.5px dashed ${C.line}`, marginTop: i === 0 ? 6 : 0 }}>
          <div style={{ display: "flex", width: lead, flexShrink: 0 }}>{r.lead}</div>
          <div style={{ display: "flex", flexDirection: "column", width: inner - lead }}>
            <div style={{ display: "block", width: inner - lead, overflow: "hidden", whiteSpace: "nowrap", textOverflow: "ellipsis", fontFamily: FACE.display, fontSize: 33, lineHeight: 1.1, color: C.ink }}>{r.title}</div>
            <div style={{ display: "flex", marginTop: 4, fontFamily: FACE.mono, fontSize: 15, letterSpacing: "0.08em", textTransform: "uppercase", color: C.ink3, lineHeight: 1.2 }}>{r.note}</div>
          </div>
        </div>
      ))}
    </div>
  );
}

const ordinal = (i: number) => <div style={{ fontFamily: FACE.mono, fontWeight: 500, fontSize: 18, color: C.accent, letterSpacing: "0.06em" }}>{String(i + 1).padStart(2, "0")}</div>;

function Monogram({ name, size }: { name: string; size: number }) {
  return (
    <div style={{ display: "flex", alignItems: "center", justifyContent: "center", width: size, height: size, borderRadius: size / 2, backgroundColor: C.accent, color: C.accentInk, fontFamily: FACE.display, fontSize: Math.round(size * 0.46), lineHeight: 1, flexShrink: 0 }}>
      <div style={{ marginTop: Math.round(size * 0.06) }}>{initialsOf(name)}</div>
    </div>
  );
}

function ProfileCard({ d }: { d: ProfileCardData }) {
  const size = titleSize(d.name, { width: 540, lines: 2, max: 84, min: 52 });
  const tickLabel = d.tick === "trusted_guide" ? "Trusted guide" : d.tick === "verified_traveler" ? "Verified traveler" : null;
  return (
    <Paper>
      <Layer style={{ padding: `52px ${MX}px 48px` }}>
        <Header right={d.demo ? <DemoPill /> : null} />
        <div style={{ display: "flex", flex: 1, marginTop: 30 }}>
          <div style={{ display: "flex", flexDirection: "column", width: 560 }}>
            {d.trips.length > 0 ? <Monogram name={d.name} size={64} /> : null}
            <div style={{ display: "block", lineClamp: 2, marginTop: d.trips.length > 0 ? 18 : 20, fontFamily: FACE.display, fontSize: size, lineHeight: 1.0, letterSpacing: "-0.01em" }}>{d.name}</div>
            <div style={{ display: "flex", alignItems: "center", marginTop: 12 }}>
              <div style={{ fontFamily: FACE.text, fontWeight: 600, fontSize: 26, color: C.ink, lineHeight: 1.2 }}>{`@${d.handle}`}</div>
              {d.tick ? <div style={{ display: "flex", marginLeft: 8 }}><Tick tick={d.tick} size={26} /></div> : null}
              {tickLabel ? <Eyebrow size={15} color={d.tick === "trusted_guide" ? C.accentDeep : INFO} style={{ marginLeft: 8 }}>{tickLabel}</Eyebrow> : null}
            </div>
            {d.home ? (
              <div style={{ display: "flex", alignItems: "center", marginTop: 12 }}>
                <Eyebrow size={15}>Home</Eyebrow>
                <div style={{ marginLeft: 10, fontFamily: FACE.text, fontSize: 22, color: C.ink2, lineHeight: 1.2 }}>{d.home}</div>
              </div>
            ) : null}
            <div style={{ display: "flex", flex: 1 }} />
            <Stats stats={d.stats} size={46} />
          </div>
          <div style={{ display: "flex", flex: 1, alignItems: "center", justifyContent: "flex-end" }}>
            {d.trips.length > 0
              ? <ListPanel label={d.listLabel} width={480} rows={d.trips.map((t, i) => ({ lead: ordinal(i), title: t.title, note: t.note }))} />
              : (
                <div style={{ display: "flex", flexDirection: "column", alignItems: "center", width: 480 }}>
                  <Monogram name={d.name} size={220} />
                  <Eyebrow size={16} style={{ marginTop: 22 }}>No trips posted yet</Eyebrow>
                </div>
              )}
          </div>
        </div>
      </Layer>
    </Paper>
  );
}

/* ------------------------------------------------------------------ invite */

function InviteCard({ d }: { d: InviteCardData }) {
  const phrase = [...words("Plan"), ...words(d.title), ...words("together", { italic: true, color: C.accent })];
  const size = titleSize(`Plan ${d.title} together`, { width: 700, lines: 3, max: 92, min: 52 });
  return (
    <Paper>
      <Layer style={{ padding: `52px ${MX}px 48px` }}>
        <Header right={<Eyebrow>Group trip invite</Eyebrow>} />
        <div style={{ display: "flex", flex: 1 }}>
          <div style={{ display: "flex", flexDirection: "column", justifyContent: "center", width: 720, paddingRight: 20 }}>
            <Eyebrow size={19} color={C.accent}>{d.organizer ? `${d.organizer} invited you` : "You're invited"}</Eyebrow>
            <Words words={phrase} size={size} style={{ marginTop: 16, width: 700 }} />
            {d.route ? <div style={{ display: "flex", marginTop: 22 }}><RouteLine route={d.route} size={26} /></div> : null}
            <div style={{ display: "flex", width: 640, marginTop: 18, fontFamily: FACE.text, fontSize: 22, lineHeight: 1.35, color: C.ink2 }}>
              {`${d.organizer ?? "The organizer"} is planning it in Trip Studio. Join to see the plan and vote on what is still open.`}
            </div>
          </div>
          <div style={{ display: "flex", flex: 1, alignItems: "center", justifyContent: "flex-end" }}>
            <div style={{ display: "flex", flexDirection: "column", position: "relative", width: 300, height: 400, backgroundColor: C.accent, borderRadius: 24, padding: "30px 30px 28px", color: C.accentInk, transform: "rotate(3deg)", boxShadow: "0 18px 40px rgba(27,25,21,0.18)" }}>
              <Eyebrow size={15} color="rgba(255,250,244,0.8)">{d.dates ?? "Admit one"}</Eyebrow>
              <div style={{ display: "flex", flexDirection: "column", marginTop: 20 }}>
                <div style={{ fontFamily: FACE.display, fontSize: 64, lineHeight: 0.95 }}>Join</div>
                <div style={{ fontFamily: FACE.display, fontStyle: "italic", fontSize: 64, lineHeight: 0.95 }}>the trip</div>
              </div>
              <div style={{ display: "flex", flex: 1 }} />
              <div style={{ position: "absolute", left: -16, top: 262, width: 32, height: 32, borderRadius: 16, backgroundColor: C.paper }} />
              <div style={{ position: "absolute", right: -16, top: 262, width: 32, height: 32, borderRadius: 16, backgroundColor: C.paper }} />
              <div style={{ display: "flex", borderTop: "2px dashed rgba(255,250,244,0.55)", marginBottom: 26 }} />
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                <div style={{ fontFamily: FACE.text, fontWeight: 600, fontSize: 22 }}>Vote on the plan</div>
                <Arrow size={26} color={C.accentInk} />
              </div>
            </div>
          </div>
        </div>
      </Layer>
    </Paper>
  );
}

/* ------------------------------------------------------------------ destination / airport */

function LevelPill({ level }: { level: VerifiedLevel }) {
  const strong = level !== "planned";
  return (
    <div style={{ display: "flex", padding: "5px 9px 4px", borderRadius: 999, border: `1.5px solid ${strong ? C.accent : C.lineStrong}`, color: strong ? C.accent : C.ink3, fontFamily: FACE.mono, fontWeight: 500, fontSize: 11, letterSpacing: "0.1em", textTransform: "uppercase", lineHeight: 1 }}>
      {VERIFIED_LABEL[level].word}
    </div>
  );
}

function PlaceCard({ d }: { d: PlaceCardData }) {
  // "verified by travelers" only once there are travelers to speak for it
  const some = d.trips.length > 0;
  const phrase = some ? [...words(`${d.lead} ${d.place},`), ...words("verified by travelers", { italic: true, color: C.accent })] : [...words(d.lead), ...words(d.place, { italic: true })];
  const size = titleSize(some ? `${d.lead} ${d.place}, verified by travelers` : `${d.lead} ${d.place}`, { width: 560, lines: 3, max: 84, min: 50 });
  return (
    <Paper>
      <Layer style={{ padding: `52px ${MX}px 48px` }}>
        <Header right={d.demo ? <DemoPill /> : null} />
        <div style={{ display: "flex", flex: 1 }}>
          <div style={{ display: "flex", flexDirection: "column", justifyContent: "center", width: 580, paddingRight: 20 }}>
            <Eyebrow size={19} color={C.accent}>{d.where ? `${d.where} · ${d.count}` : d.count}</Eyebrow>
            <Words words={phrase} size={size} style={{ marginTop: 16, width: 560 }} />
            <div style={{ display: "flex", width: 520, marginTop: 20, fontFamily: FACE.text, fontSize: 22, lineHeight: 1.35, color: C.ink2 }}>
              {!some
                ? "No trip has been shared here yet. Plan one and be the first."
                : d.lead === "Trips from" ? `The flights already work from ${d.where ?? d.place}. Copy one and make it yours.` : "Booked and taken trips first. Copy one and make it yours."}
            </div>
          </div>
          <div style={{ display: "flex", flex: 1, alignItems: "center", justifyContent: "flex-end" }}>
            {some
              ? <ListPanel label="Trips travelers took" width={500} lead={96} rows={d.trips.map((t) => ({ lead: <LevelPill level={t.verified} />, title: t.title, note: t.note }))} />
              : <div style={{ display: "flex", opacity: 0.9 }}><Mark size={240} /></div>}
          </div>
        </div>
      </Layer>
    </Paper>
  );
}

/* ------------------------------------------------------------------ */

export function Card({ d }: { d: CardData }) {
  switch (d.kind) {
    case "trip": return d.photo ? <TripOnPhoto d={d} photo={d.photo} /> : <TripOnPaper d={d} />;
    case "plain": return <Plain d={d} />;
    case "profile": return <ProfileCard d={d} />;
    case "invite": return <InviteCard d={d} />;
    case "place": return <PlaceCard d={d} />;
  }
}
