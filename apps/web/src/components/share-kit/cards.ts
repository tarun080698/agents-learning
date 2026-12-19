import {
  cardAlt, clamp, countWords, dayStamp, ellipsize, fitText, plural, VERIFIED_LABEL, wrapText, type CardKind, type ShareModel,
} from "./helpers";
import {
  arrowText, barcode, C, check, dayColor, demoPill, drawCover, eyebrow, footer, grain, H, measure, MX, paper, pill, plane,
  roundRect, setFont, stamp, text, W, wash, type Ctx, type Faces,
} from "./paint";
import { drawMap, layoutMap } from "./routeMap";

export interface Assets { faces: Faces; images: Map<string, HTMLImageElement> }
export interface CardSpec { kind: CardKind; label: string; alt: string; draw: (ctx: Ctx, a: Assets) => void }

const DAY_ON_INK = ["#35c2bd", "#f2b23d", "#a98be6", "#f07795", "#6cc474", "#6aa6f2", "#e39258"] as const;
const FULL = { x: 0, y: 0, w: W, h: H };
const HEAD_Y = 214;

/** The cards for a trip, in the order they are offered. Moments (or highlights) only when there is something to say. */
export function cardsFor(m: ShareModel): CardSpec[] {
  const cards: CardSpec[] = [
    { kind: "cover", label: "Cover", alt: cardAlt("cover", m), draw: (ctx, a) => coverCard(ctx, a, m) },
    { kind: "route", label: "Route", alt: cardAlt("route", m), draw: (ctx, a) => routeCard(ctx, a, m) },
    { kind: "days", label: "Days", alt: cardAlt("days", m), draw: (ctx, a) => daysCard(ctx, a, m) },
    { kind: "cost", label: "Cost", alt: cardAlt("cost", m), draw: (ctx, a) => costCard(ctx, a, m) },
  ];
  if (m.moments.length > 0 || m.highlights.length >= 2) {
    cards.push({ kind: "moments", label: m.moments.length > 0 ? "Moments" : "Highlights", alt: cardAlt("moments", m), draw: (ctx, a) => momentsCard(ctx, a, m) });
  }
  return cards;
}

function header(ctx: Ctx, f: Faces, m: ShareModel, label: string, tone: "light" | "dark" | "accent", right?: string): void {
  const fg = tone === "light" ? C.ink3 : "rgba(255,250,244,0.78)";
  eyebrow(ctx, f, label, MX, HEAD_Y, { size: 25, color: fg });
  if (m.demo) demoPill(ctx, f, W - MX, HEAD_Y - 38, tone === "light");
  else if (right) eyebrow(ctx, f, right, W - MX, HEAD_Y, { size: 25, color: fg, align: "right" });
}

/** A title set as large as it can be within `maxLines`, top line's baseline at `y`. Returns the last baseline. */
function title(ctx: Ctx, f: Faces, s: string, x: number, y: number, o: { width: number; sizes: number[]; maxLines: number; color: string; lead?: number; italic?: boolean }): { last: number; size: number } {
  const fitted = fitText(s, o.width, o.maxLines, o.sizes, (str, size) => { setFont(ctx, f, "display", size, 400, o.italic); return measure(ctx, str); });
  setFont(ctx, f, "display", fitted.size, 400, o.italic);
  const lead = fitted.size * (o.lead ?? 0.96);
  fitted.lines.forEach((line, i) => text(ctx, line, x, y + i * lead, { color: o.color }));
  return { last: y + (fitted.lines.length - 1) * lead, size: fitted.size };
}

/* ------------------------------------------------------------------ cover */

function coverCard(ctx: Ctx, a: Assets, m: ShareModel): void {
  const f = a.faces;
  const img = m.cover ? a.images.get(m.cover) : undefined;
  if (img) drawCover(ctx, img, FULL, { x: 0.5, y: 0.42 }); else wash(ctx, m.title, FULL);

  const top = ctx.createLinearGradient(0, 0, 0, 560);
  top.addColorStop(0, "rgba(12,10,8,0.58)");
  top.addColorStop(1, "rgba(12,10,8,0)");
  ctx.fillStyle = top;
  ctx.fillRect(0, 0, W, 560);
  const bottom = ctx.createLinearGradient(0, 620, 0, H);
  bottom.addColorStop(0, "rgba(12,10,8,0)");
  bottom.addColorStop(0.38, "rgba(12,10,8,0.5)");
  bottom.addColorStop(0.72, "rgba(12,10,8,0.86)");
  bottom.addColorStop(1, "rgba(12,10,8,0.94)");
  ctx.fillStyle = bottom;
  ctx.fillRect(0, 620, W, H - 620);
  grain(ctx, 0.4);

  // Who: the author, and how far the trip got.
  const avatar = m.author.avatar ? a.images.get(m.author.avatar) : undefined;
  const ax = MX + 30, ay = HEAD_Y - 10;
  ctx.save();
  ctx.beginPath(); ctx.arc(ax, ay, 30, 0, Math.PI * 2); ctx.closePath();
  if (avatar) { ctx.clip(); drawCover(ctx, avatar, { x: ax - 30, y: ay - 30, w: 60, h: 60 }); } else { ctx.fillStyle = C.accent; ctx.fill(); }
  ctx.restore();
  ctx.strokeStyle = "rgba(255,250,244,0.85)"; ctx.lineWidth = 3;
  ctx.beginPath(); ctx.arc(ax, ay, 30, 0, Math.PI * 2); ctx.stroke();
  if (!avatar) { setFont(ctx, f, "text", 28, 700); text(ctx, (m.author.name || m.author.handle).charAt(0).toUpperCase(), ax, ay + 10, { align: "center", color: C.accentInk }); }
  setFont(ctx, f, "text", 30, 600);
  const hw = text(ctx, `@${m.author.handle}`, MX + 76, HEAD_Y, { color: "#fffaf4" });
  if (m.author.tick) {
    const tx = MX + 76 + hw + 24;
    ctx.fillStyle = C.accent; ctx.beginPath(); ctx.arc(tx, HEAD_Y - 10, 15, 0, Math.PI * 2); ctx.fill();
    check(ctx, tx, HEAD_Y - 10, 13, "#fffaf4", 3.2);
  }
  if (m.demo) demoPill(ctx, f, W - MX, HEAD_Y - 38, false);
  else pill(ctx, f, VERIFIED_LABEL[m.verified].word, W - MX, HEAD_Y - 40, { align: "right", color: "#fffaf4", stroke: "rgba(255,250,244,0.7)", fill: "rgba(12,10,8,0.22)", size: 22, h: 54, icon: (cx, cy) => { check(ctx, cx, cy, 16, m.verified === "planned" ? "rgba(255,250,244,0.8)" : "#ff8a6c", 3.4); return 0; } });

  // The ticket: the way in and the way home.
  const ty = 1384, th = 124, tw = W - MX * 2, stub = 168;
  const showTicket = m.ticket.includes("→");
  const flights = m.route.away != null;
  if (showTicket) {
    ctx.save();
    roundRect(ctx, MX, ty, tw, th, 26);
    ctx.clip();
    if (img && "filter" in ctx) {
      ctx.filter = "blur(26px) saturate(1.2) brightness(0.8)";
      drawCover(ctx, img, FULL, { x: 0.5, y: 0.42 });
      ctx.filter = "none";
    }
    ctx.fillStyle = "rgba(255,250,244,0.13)";
    ctx.fillRect(MX, ty, tw, th);
    ctx.restore();
    roundRect(ctx, MX, ty, tw, th, 26);
    ctx.strokeStyle = "rgba(255,250,244,0.4)"; ctx.lineWidth = 2; ctx.stroke();
    ctx.save();
    ctx.fillStyle = "rgba(255,250,244,0.5)";
    for (let y = ty + 16; y < ty + th - 10; y += 14) { ctx.beginPath(); ctx.arc(MX + stub, y, 2.4, 0, Math.PI * 2); ctx.fill(); }
    ctx.restore();
    if (flights) plane(ctx, MX + stub / 2, ty + 50, -Math.PI / 4, 40, "#fffaf4");
    else routeGlyph(ctx, MX + stub / 2, ty + 50, "#fffaf4");
    eyebrow(ctx, f, flights ? "Flights" : "Route", MX + stub / 2, ty + 100, { size: 17, color: "rgba(255,250,244,0.75)", align: "center" });
    let size = 46;
    setFont(ctx, f, "mono", size, 500);
    const avail = tw - stub - 64;
    while (size > 26 && arrowText(ctx, m.ticket, 0, 0, { color: "#fff", tracking: size * 0.06, dryRun: true }) > avail) { size -= 2; setFont(ctx, f, "mono", size, 500); }
    arrowText(ctx, m.ticket, MX + stub + 34, ty + th / 2 + size * 0.36, { color: "#fffaf4", tracking: size * 0.06, arrowColor: "#ff8a6c" });
  }

  // Title block, laid out upwards from the ticket.
  const sub = [plural(m.nights, "night"), m.travelers, m.bases.length > 1 ? m.bases.map((b) => b.name).join(" → ") : m.bases[0]?.name ?? null].filter(Boolean).join("  ·  ");
  setFont(ctx, f, "text", 33, 500);
  let subLine = sub;
  if (arrowText(ctx, subLine, 0, 0, { color: "#fff", dryRun: true }) > W - MX * 2) subLine = [plural(m.nights, "night"), m.travelers].join("  ·  ");
  const subY = (showTicket ? ty : 1500) - 50;
  arrowText(ctx, subLine, MX, subY, { color: "rgba(255,250,244,0.88)", arrowW: 26, gap: 12 });

  const fitted = fitText(m.title, W - MX * 2, 3, [176, 160, 148, 136, 124, 112, 100, 92], (s, size) => { setFont(ctx, f, "display", size); return measure(ctx, s); });
  const lead = fitted.size * 0.94;
  const lastY = subY - 70;
  const firstY = lastY - (fitted.lines.length - 1) * lead;
  ctx.save();
  ctx.shadowColor = "rgba(0,0,0,0.25)"; ctx.shadowBlur = 30;
  setFont(ctx, f, "display", fitted.size);
  fitted.lines.forEach((line, i) => text(ctx, line, MX - fitted.size * 0.03, firstY + i * lead, { color: "#fffaf4" }));
  ctx.restore();
  const where = [m.country && m.country !== m.destination ? m.country : m.destination, m.dates].filter(Boolean).join("  ·  ");
  eyebrow(ctx, f, where, MX, firstY - fitted.size * 0.86 - 10, { size: 25, color: "rgba(255,250,244,0.85)" });

  footer(ctx, f, m.shortUrl, "dark");
}

/** Two stops joined by a curve: the ticket's mark for a trip without flights. */
function routeGlyph(ctx: Ctx, cx: number, cy: number, color: string): void {
  ctx.save();
  ctx.strokeStyle = color; ctx.fillStyle = color; ctx.lineWidth = 3.5; ctx.lineCap = "round";
  ctx.beginPath(); ctx.moveTo(cx - 16, cy + 12); ctx.bezierCurveTo(cx - 16, cy - 6, cx + 16, cy + 6, cx + 16, cy - 12); ctx.stroke();
  ctx.beginPath(); ctx.arc(cx - 16, cy + 12, 6, 0, Math.PI * 2); ctx.fill();
  ctx.beginPath(); ctx.arc(cx + 16, cy - 12, 6, 0, Math.PI * 2); ctx.fill();
  ctx.restore();
}

/* ------------------------------------------------------------------ route */

function routeCard(ctx: Ctx, a: Assets, m: ShareModel): void {
  const f = a.faces;
  paper(ctx);
  header(ctx, f, m, "The route", "light", m.dates || undefined);
  const t = title(ctx, f, m.destination, MX - 4, 352, { width: W - MX * 2, sizes: [140, 124, 108, 96, 84], maxLines: 2, color: C.ink });
  const names = m.bases.map((b) => b.name);
  const sub = `${names.length > 2 ? `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}` : names.join(", then ")}${names.length ? "  ·  " : ""}${plural(m.nights, "night")}`;
  setFont(ctx, f, "text", 32, 500);
  text(ctx, ellipsize(sub, W - MX * 2, (s) => measure(ctx, s)), MX, t.last + 66, { color: C.ink2 });

  const top = t.last + 100;
  const box = { x: 36, y: top, w: W - 72, h: 1356 - top };
  const L = layoutMap(ctx, f, m.route, box, { pin: 30, label: 62, nights: 22 });
  drawMap(ctx, f, L);

  // Three numbers.
  const stops = new Set(m.route.stops.filter((s) => s.kind === "base").map((s) => s.n)).size;
  const stats: [string, string][] = [
    [String(m.nights), m.nights === 1 ? "Night" : "Nights"],
    [String(stops || m.bases.length), stops === 1 ? "Stop" : "Stops"],
    m.route.km > 0 ? [m.route.km.toLocaleString("en-US"), "Km traveled"] : [String(m.dayCount), "Days"],
  ];
  const colW = (W - MX * 2) / 3;
  ctx.fillStyle = C.lineStrong;
  ctx.fillRect(MX, 1384, W - MX * 2, 2);
  stats.forEach(([n, label], i) => {
    const x = MX + colW * i + (i === 0 ? 0 : 36);
    if (i > 0) ctx.fillRect(MX + colW * i, 1412, 2, 104);
    setFont(ctx, f, "display", 96);
    text(ctx, n, x, 1484, { color: i === 2 ? C.accent : C.ink });
    eyebrow(ctx, f, label, x + 2, 1522, { size: 20 });
  });
  footer(ctx, f, m.shortUrl, "light");
  grain(ctx, 0.5);
}

/* ------------------------------------------------------------------ days */

function daysCard(ctx: Ctx, a: Assets, m: ShareModel): void {
  const f = a.faces;
  paper(ctx);
  header(ctx, f, m, "Day by day", "light", m.dates || undefined);
  const t = title(ctx, f, `${countWords(m.dayCount, "day")} in ${m.destination}`, MX - 4, 352, { width: W - MX * 2, sizes: [128, 112, 100, 88, 80], maxLines: 2, color: C.ink });

  const top = t.last + 74, bottom = 1514;
  const groups = m.groups;
  const showHeads = groups.length > 1 || groups[0]?.base != null;
  const rows = groups.reduce((n, g) => n + g.days.length, 0);
  const headH = showHeads ? (groups.length > 3 ? 56 : 66) : 0;
  const space = bottom - top;
  const rowH = clamp((space - headH * groups.length) / Math.max(1, rows), 50, 98);
  // When everything cannot fit, show as many days as can (with their headers) and keep a row for "+ N more".
  let budget = rows;
  if (rows * rowH + headH * groups.length > space + 0.5) {
    let used = 0;
    budget = 0;
    outer: for (const g of groups) {
      if (used + headH + rowH * 2 > space) break;
      used += headH;
      for (let i = 0; i < g.days.length; i++) {
        if (used + rowH * 2 > space) break outer;
        used += rowH;
        budget++;
      }
    }
  }
  const fs = Math.round(clamp(rowH * 0.42, 29, 38));
  const dotR = Math.round(clamp(rowH * 0.3, 19, 27));
  let y = top;
  let shown = 0;
  for (const g of groups) {
    if (shown >= budget) break;
    if (showHeads) {
      const label = g.base ? `${g.base}  ·  ${plural(g.nights, "night")}` : `${plural(g.nights, "night")}`;
      const lw = eyebrow(ctx, f, label, MX, y + 40, { size: 22, color: C.accentDeep });
      ctx.fillStyle = C.line;
      ctx.fillRect(MX + lw + 22, y + 32, W - MX * 2 - lw - 22, 2);
      y += headH;
    }
    const firstY = y;
    const visible = g.days.slice(0, Math.max(0, budget - shown));
    if (visible.length > 1) {
      ctx.fillStyle = C.lineStrong;
      ctx.fillRect(MX + dotR - 1.5, firstY + rowH / 2, 3, (visible.length - 1) * rowH);
    }
    for (const d of visible) {
      const cy = y + rowH / 2;
      ctx.fillStyle = dayColor(d.index);
      ctx.beginPath(); ctx.arc(MX + dotR, cy, dotR, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = C.paper; ctx.lineWidth = 5; ctx.stroke();
      setFont(ctx, f, "text", Math.round(dotR * 0.95), 700);
      text(ctx, String(d.index + 1), MX + dotR, cy + dotR * 0.34, { align: "center", color: "#ffffff" });
      const stampText = dayStamp(m.start, d.index);
      const sw = stampText ? eyebrow(ctx, f, stampText, W - MX, cy + 8, { size: 20, align: "right" }) : 0;
      setFont(ctx, f, "text", fs, 500);
      const tx = MX + dotR * 2 + 26;
      text(ctx, ellipsize(d.title, W - MX - tx - sw - 28, (s) => measure(ctx, s)), tx, cy + fs * 0.35, { color: C.ink });
      y += rowH;
      shown++;
    }
  }
  if (shown < rows) {
    setFont(ctx, f, "text", fs, 500);
    text(ctx, `+ ${plural(rows - shown, "more day")}`, MX + dotR * 2 + 26, y + rowH / 2 + fs * 0.35, { color: C.ink3 });
  }
  footer(ctx, f, m.shortUrl, "light");
  grain(ctx, 0.5);
}

/* ------------------------------------------------------------------ cost */

function zigzag(ctx: Ctx, x: number, y: number, w: number, h: number, tooth = 22, depth = 11): void {
  ctx.beginPath();
  ctx.moveTo(x, y + depth);
  for (let cx = x; cx < x + w; cx += tooth) { ctx.lineTo(cx + tooth / 2, y); ctx.lineTo(Math.min(cx + tooth, x + w), y + depth); }
  ctx.lineTo(x + w, y + h - depth);
  for (let cx = x + w; cx > x; cx -= tooth) { ctx.lineTo(cx - tooth / 2, y + h); ctx.lineTo(Math.max(cx - tooth, x), y + h - depth); }
  ctx.closePath();
}

function dashed(ctx: Ctx, x1: number, x2: number, y: number): void {
  ctx.save();
  ctx.strokeStyle = C.lineStrong; ctx.lineWidth = 2; ctx.setLineDash([10, 9]);
  ctx.beginPath(); ctx.moveTo(x1, y); ctx.lineTo(x2, y); ctx.stroke();
  ctx.restore();
}

const STAMP_R = 116;

/** The receipt's printed lines, from `ry` down. Returns where they end and where the stamp goes. */
function receiptBody(ctx: Ctx, f: Faces, m: ShareModel, rx: number, ry: number, rw: number): { end: number; stampY: number } {
  const px = rx + 62, pw = rw - 124, R = px + pw;
  let y = ry + 84;
  eyebrow(ctx, f, "Receipt", px, y, { size: 21 });
  eyebrow(ctx, f, `No. ${m.token}`, R, y, { size: 21, align: "right" });
  y += 98;
  const dest = fitText(m.destination, pw, 1, [96, 84, 72, 62, 54], (s, size) => { setFont(ctx, f, "display", size); return measure(ctx, s); });
  setFont(ctx, f, "display", dest.size);
  text(ctx, dest.lines[0] ?? "", px - 3, y, { color: C.ink });
  y += 48;
  eyebrow(ctx, f, [m.dates, m.travelers].filter(Boolean).join("  ·  "), px, y, { size: 21, color: C.ink2 });
  y += 40;
  dashed(ctx, px, R, y);

  // The figure, with room beside it for the stamp.
  const hasSpent = m.cost.spent != null;
  y += 66;
  const figureTop = y;
  eyebrow(ctx, f, hasSpent ? "Spent per person, all in" : "Planned per person, all in", px, y, { size: 22, color: C.ink2 });
  const big = fitText(hasSpent ? m.cost.spent! : m.cost.planned, pw - STAMP_R * 2 - 24, 1, [184, 168, 150, 134, 118, 104, 92], (s, size) => { setFont(ctx, f, "display", size); return measure(ctx, s); });
  y += big.size * 0.86 + 12;
  setFont(ctx, f, "display", big.size);
  text(ctx, big.lines[0] ?? "", px - big.size * 0.04, y, { color: C.ink });
  const stampY = (figureTop + y) / 2 + 6;

  if (hasSpent && m.cost.spentValue != null) {
    y += 64;
    const max = Math.max(m.cost.plannedValue, m.cost.spentValue, 1);
    const rows: [string, number, string, string][] = [["Planned", m.cost.plannedValue, m.cost.planned, C.ink], ["Spent", m.cost.spentValue, m.cost.spent!, C.accent]];
    setFont(ctx, f, "mono", 27, 500);
    const moneyW = Math.max(...rows.map((r) => measure(ctx, r[2])));
    const barX = px + 140, barW = pw - 140 - moneyW - 30;
    for (const [label, value, money, color] of rows) {
      eyebrow(ctx, f, label, px, y + 8, { size: 21, color: C.ink2 });
      roundRect(ctx, barX, y - 11, barW, 22, 11); ctx.fillStyle = C.sunken; ctx.fill();
      roundRect(ctx, barX, y - 11, Math.max(22, (barW * value) / max), 22, 11); ctx.fillStyle = color; ctx.fill();
      setFont(ctx, f, "mono", 27, 500);
      text(ctx, money, R, y + 10, { align: "right", color: C.ink });
      y += 58;
    }
    if (m.cost.delta) {
      y += 8;
      setFont(ctx, f, "text", 31, 650);
      const color = m.cost.delta.under ? C.ok : C.accentDeep;
      ctx.fillStyle = color; ctx.beginPath(); ctx.arc(px + 16, y - 10, 16, 0, Math.PI * 2); ctx.fill();
      if (m.cost.delta.under) check(ctx, px + 16, y - 10, 13, C.surface, 3.2);
      else { ctx.fillStyle = C.surface; ctx.fillRect(px + 8, y - 12, 16, 4); }
      text(ctx, m.cost.delta.text, px + 46, y, { color });
    } else y -= 40;
  } else {
    y += 62;
    setFont(ctx, f, "text", 29, 500);
    text(ctx, "The plan, priced. Spending not logged yet.", px, y, { color: C.ink2 });
  }

  y += 42;
  dashed(ctx, px, R, y);
  y += 16;
  const lines: [string, string][] = [
    ["Nights", String(m.nights)],
    ["Travelers", m.travelers],
    ...(m.cost.perNight ? [["Per night, per person", m.cost.perNight] as [string, string]] : []),
    ["Trip total, planned", m.cost.total],
  ];
  for (const [k, v] of lines) {
    y += 50;
    setFont(ctx, f, "mono", 25, 400);
    const kw = text(ctx, k, px, y, { color: C.ink2 });
    setFont(ctx, f, "mono", 25, 500);
    const vw = text(ctx, v, R, y, { align: "right", color: C.ink });
    ctx.save(); ctx.fillStyle = C.lineStrong;
    for (let dx = px + kw + 18; dx < R - vw - 14; dx += 13) { ctx.beginPath(); ctx.arc(dx, y - 7, 1.7, 0, Math.PI * 2); ctx.fill(); }
    ctx.restore();
  }
  if (m.cost.unpriced > 0) {
    y += 42;
    eyebrow(ctx, f, `+ ${plural(m.cost.unpriced, "item")} not priced yet`, px, y, { size: 18, color: C.ink3 });
  }
  return { end: y, stampY };
}

function costCard(ctx: Ctx, a: Assets, m: ShareModel): void {
  const f = a.faces;
  ctx.fillStyle = C.accent;
  ctx.fillRect(0, 0, W, H);
  const glow = ctx.createRadialGradient(W * 0.2, 120, 20, W * 0.2, 120, H * 0.9);
  glow.addColorStop(0, "rgba(255,170,120,0.35)");
  glow.addColorStop(1, "rgba(120,20,8,0.25)");
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, W, H);
  header(ctx, f, m, "What it cost", "accent", `@${m.author.handle}`);

  // Measure the printed lines on scratch paper, so the receipt is as long as it needs to be.
  const rx = 100, rw = W - 200;
  const scratch = document.createElement("canvas");
  scratch.width = W; scratch.height = H;
  const sctx = scratch.getContext("2d");
  const dry = sctx ? receiptBody(sctx, f, m, rx, 0, rw) : { end: 1000, stampY: 0 };
  const rh = Math.min(1236, Math.max(900, dry.end + 230));
  const ry = Math.round(270 + Math.max(0, (1236 - rh) / 2));

  ctx.save();
  ctx.translate(W / 2, ry + rh / 2);
  ctx.rotate(-0.018);
  ctx.translate(-W / 2, -(ry + rh / 2));
  ctx.shadowColor = "rgba(60,10,2,0.42)"; ctx.shadowBlur = 50; ctx.shadowOffsetY = 26;
  zigzag(ctx, rx, ry, rw, rh);
  ctx.fillStyle = C.surface;
  ctx.fill();
  ctx.shadowColor = "transparent";
  ctx.save(); zigzag(ctx, rx, ry, rw, rh); ctx.clip(); grain(ctx, 0.35, { x: rx, y: ry, w: rw, h: rh }); ctx.restore();

  const body = receiptBody(ctx, f, m, rx, ry, rw);
  const px = rx + 62, R = rx + rw - 62;
  const by = Math.max(body.end + 48, ry + rh - 126);
  barcode(ctx, px, by, 340, 54, m.token, C.ink);
  eyebrow(ctx, f, "Copy this trip", R, by + 24, { size: 19, align: "right", color: C.ink2 });
  eyebrow(ctx, f, m.token, R, by + 54, { size: 19, align: "right", color: C.ink3 });
  stamp(ctx, f, R - STAMP_R + 6, body.stampY, STAMP_R, m.verified, m.verified === "planned" ? C.ink2 : C.accent, -0.24);
  ctx.restore();

  footer(ctx, f, m.shortUrl, "accent");
  grain(ctx, 0.3);
}

/* ------------------------------------------------------------------ moments */

function print(ctx: Ctx, img: HTMLImageElement, cx: number, cy: number, w: number, h: number, rot: number): void {
  const border = 16, bottom = 70;
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(rot);
  ctx.shadowColor = "rgba(0,0,0,0.5)"; ctx.shadowBlur = 40; ctx.shadowOffsetY = 18;
  ctx.fillStyle = "#f7f3ea";
  ctx.fillRect(-w / 2, -h / 2, w, h);
  ctx.shadowColor = "transparent";
  drawCover(ctx, img, { x: -w / 2 + border, y: -h / 2 + border, w: w - border * 2, h: h - border - bottom });
  ctx.restore();
}

function momentsCard(ctx: Ctx, a: Assets, m: ShareModel): void {
  const f = a.faces;
  ctx.fillStyle = C.ink;
  ctx.fillRect(0, 0, W, H);
  const glow = ctx.createRadialGradient(W * 0.75, 380, 20, W * 0.75, 380, H * 0.8);
  glow.addColorStop(0, "rgba(255,107,71,0.16)");
  glow.addColorStop(1, "rgba(255,107,71,0)");
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, W, H);
  const useMoments = m.moments.length > 0;
  header(ctx, f, m, useMoments ? "Moments" : "Highlights", "dark", `@${m.author.handle}`);

  const pics = m.photos.filter((p) => p !== m.cover).concat(m.cover ? [m.cover] : []).map((p) => a.images.get(p)).filter((x): x is HTMLImageElement => Boolean(x)).slice(0, 2);
  let y = 300;
  if (pics.length === 2) {
    print(ctx, pics[0]!, 350, 620, 440, 520, -0.085);
    print(ctx, pics[1]!, 738, 660, 420, 500, 0.075);
    y = 980;
  } else if (pics.length === 1) {
    print(ctx, pics[0]!, W / 2, 620, 600, 600, -0.045);
    y = 990;
  } else {
    plane(ctx, W - MX - 40, 330, -Math.PI / 5, 64, "rgba(255,250,244,0.16)");
    y = 360;
  }

  type Item = { tag: string; color: string; text: string; note: string };
  const items: Item[] = useMoments
    ? m.moments.map((x) => ({ tag: [x.dayIndex != null ? `Day ${x.dayIndex + 1}` : null, x.base].filter(Boolean).join("  ·  ") || "Moment", color: x.dayIndex != null ? DAY_ON_INK[x.dayIndex % 7]! : "#ff8a6c", text: `\u201C${x.title}\u201D`, note: x.note }))
    : m.highlights.slice(0, 5).map((h, i) => ({ tag: `Highlight ${i + 1}`, color: DAY_ON_INK[i % 7]!, text: h, note: "" }));

  // The largest type (with notes, when they fit) that sets every item above the stub.
  const limit = 1508;
  const sizes = pics.length > 0 ? [76, 68, 62, 56, 50, 46] : [92, 84, 76, 68, 60, 52];
  type Set = { size: number; notes: boolean; blocks: { it: Item; lines: string[]; noteLines: string[]; h: number }[]; total: number };
  const plan = (size: number, notes: boolean): Set => {
    const blocks = items.map((it) => {
      setFont(ctx, f, "display", size, 400, useMoments);
      const lines = wrapText(it.text, W - MX * 2, (s) => measure(ctx, s), 2);
      setFont(ctx, f, "text", 29, 400);
      const noteLines = notes && it.note ? wrapText(it.note, W - MX * 2, (s) => measure(ctx, s), 2) : [];
      const h = 40 + lines.length * size * 1.02 + (noteLines.length ? 8 + noteLines.length * 40 : 0) + 40;
      return { it, lines, noteLines, h };
    });
    return { size, notes, blocks, total: blocks.reduce((a, b) => a + b.h, 0) };
  };
  const candidates = [...sizes.map((sz) => plan(sz, useMoments)), ...sizes.map((sz) => plan(sz, false))];
  const chosen = candidates.find((c) => c.total <= limit - y) ?? candidates[candidates.length - 1]!;
  for (const b of chosen.blocks) {
    if (y + b.h > limit + 20) break;
    const size = chosen.size;
    ctx.fillStyle = b.it.color;
    ctx.beginPath(); ctx.arc(MX + 7, y + 14, 7, 0, Math.PI * 2); ctx.fill();
    eyebrow(ctx, f, b.it.tag, MX + 28, y + 22, { size: 21, color: b.it.color });
    y += 40;
    setFont(ctx, f, "display", size, 400, useMoments);
    b.lines.forEach((line, i) => { y += size * 1.02; text(ctx, line, MX - (i === 0 && line.startsWith("\u201C") ? size * 0.3 : 0), y - size * 0.2, { color: "#fffaf4" }); });
    if (b.noteLines.length) {
      y += 8;
      setFont(ctx, f, "text", 29, 400);
      b.noteLines.forEach((line) => { y += 40; text(ctx, line, MX, y - 6, { color: "rgba(255,250,244,0.68)" }); });
    }
    y += 40;
  }
  footer(ctx, f, m.shortUrl, "dark");
  grain(ctx, 0.35);
}

/** Paints a card at full size onto `canvas` (1080 by 1920 backing store). */
export function paintCard(canvas: HTMLCanvasElement, spec: CardSpec, assets: Assets): void {
  if (canvas.width !== W) canvas.width = W;
  if (canvas.height !== H) canvas.height = H;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, W, H);
  ctx.imageSmoothingQuality = "high";
  spec.draw(ctx, assets);
  ctx.restore();
}

