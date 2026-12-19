import { describe, expect, it } from "vitest";
import {
  arcControl, balanceText, bearingDeg, buildShareModel, cardAlt, dateSpan, dayGroups, displayUrl, ellipsize, fitPoints, fitText,
  graticuleStep, greatCircle, haversineKm, pickReelType, placeCode, rayToBox, reelBeats, routePlan, sampleQuad, scaleBar, shareUrl,
  slicePolyline, ticketLine, travelersText, wrapText,
} from "../helpers";
import { PORTUGAL_POST } from "../../../app/dev/share-kit/fixture";

/** A monospace stand-in for canvas measureText: every character is 10 px wide. */
const mono = (s: string): number => s.length * 10;

const LISBON = { lat: 38.7223, lng: -9.1393 };
const PORTO = { lat: 41.1579, lng: -8.6291 };
const JFK = { lat: 40.64, lng: -73.78 };

describe("geography", () => {
  it("measures great-circle distances", () => {
    expect(haversineKm(LISBON, PORTO)).toBeGreaterThan(270);
    expect(haversineKm(LISBON, PORTO)).toBeLessThan(285);
    expect(Math.round(haversineKm(JFK, LISBON) / 100) * 100).toBe(5400);
  });

  it("heads north-ish from Lisbon to Porto and west from Lisbon to New York", () => {
    const north = bearingDeg(LISBON, PORTO);
    expect(north < 20 || north > 340).toBe(true);
    const west = bearingDeg(LISBON, JFK);
    expect(west).toBeGreaterThan(270);
    expect(west).toBeLessThan(310);
  });

  it("bends a great circle poleward of the straight line", () => {
    const arc = greatCircle(JFK, LISBON, 20);
    expect(arc).toHaveLength(21);
    expect(arc[0]!.lat).toBeCloseTo(JFK.lat, 5);
    expect(arc[20]!.lng).toBeCloseTo(LISBON.lng, 5);
    expect(Math.max(...arc.map((p) => p.lat))).toBeGreaterThan(Math.max(JFK.lat, LISBON.lat) + 1);
  });

  it("fits points inside the padded box with north up", () => {
    const box = { x: 0, y: 0, w: 1000, h: 1000 };
    const fit = fitPoints([LISBON, PORTO], box, { pad: 100 });
    const a = fit.project(LISBON), b = fit.project(PORTO);
    for (const p of [a, b]) {
      expect(p.x).toBeGreaterThanOrEqual(99.9);
      expect(p.x).toBeLessThanOrEqual(900.1);
      expect(p.y).toBeGreaterThanOrEqual(99.9);
      expect(p.y).toBeLessThanOrEqual(900.1);
    }
    expect(b.y).toBeLessThan(a.y); // Porto is north of Lisbon, so higher on the card
    expect(Math.abs(b.y - a.y)).toBeCloseTo(800, 0); // the tall dimension fills the inner box
    expect(fit.view.maxLat).toBeGreaterThan(PORTO.lat);
  });

  it("keeps a sensible zoom for a single point", () => {
    const fit = fitPoints([LISBON], { x: 0, y: 0, w: 800, h: 800 }, { minSpanKm: 80 });
    const p = fit.project(LISBON);
    expect(p.x).toBeCloseTo(400, 3);
    expect(p.y).toBeCloseTo(400, 3);
    expect(fit.kmPerPx).toBeCloseTo(0.1, 2);
  });

  it("unwraps routes across the antimeridian", () => {
    const fit = fitPoints([{ lat: -17.7, lng: 178.4 }, { lat: -13.8, lng: -171.8 }], { x: 0, y: 0, w: 1000, h: 600 }, { pad: 50 });
    const fiji = fit.project({ lat: -17.7, lng: 178.4 }), samoa = fit.project({ lat: -13.8, lng: -171.8 });
    expect(samoa.x).toBeGreaterThan(fiji.x);
    expect(samoa.x - fiji.x).toBeLessThan(1000);
  });

  it("picks graticule spacing and scale bars that read well", () => {
    expect(graticuleStep(3)).toBe(0.5);
    expect(graticuleStep(40)).toBe(10);
    expect(scaleBar(0.5, 200)).toEqual({ km: 100, px: 200 });
    expect(scaleBar(3, 200).km).toBe(500);
  });

  it("finds where a ray leaves a box", () => {
    const box = { x: 0, y: 0, w: 100, h: 100 };
    expect(rayToBox({ x: 50, y: 50 }, { x: -1, y: 0 }, box)).toEqual({ x: 0, y: 50 });
    const corner = rayToBox({ x: 50, y: 50 }, { x: Math.SQRT1_2, y: -Math.SQRT1_2 }, box);
    expect(corner.x).toBeCloseTo(100);
    expect(corner.y).toBeCloseTo(0);
  });
});

describe("curves", () => {
  it("bows arcs to the left of travel and slices them by length", () => {
    const a = { x: 0, y: 0 }, b = { x: 100, y: 0 };
    const c = arcControl(a, b, 0.2);
    expect(c.x).toBe(50);
    expect(c.y).toBe(-20); // left of an eastward line on screen is up
    const pts = sampleQuad(a, c, b, 50);
    const half = slicePolyline(pts, 0.5);
    expect(half.head.x).toBeCloseTo(50, 0);
    expect(slicePolyline(pts, 1).head.x).toBeCloseTo(b.x);
    expect(slicePolyline(pts, 1).head.y).toBeCloseTo(b.y);
    expect(slicePolyline(pts, 0).pts).toHaveLength(2);
  });
});

describe("text", () => {
  it("wraps on words and ellipsizes overflow", () => {
    expect(wrapText("Alfama at golden hour", 120, mono)).toEqual(["Alfama at", "golden hour"]);
    expect(wrapText("one two three four five six", 90, mono, 2)).toEqual(["one two", "three…"]);
    expect(wrapText("Supercalifragilistic", 100, mono)).toEqual(["Supercalif", "ragilistic"]);
  });

  it("ellipsizes at a word boundary when it can", () => {
    expect(ellipsize("Port lodges of Vila Nova de Gaia", 200, mono)).toBe("Port lodges of Vila…");
    expect(ellipsize("Short", 200, mono)).toBe("Short");
  });

  it("balances lines without adding any", () => {
    const plain = wrapText("Nine nights from Lisbon to Porto", 260, mono);
    const even = balanceText("Nine nights from Lisbon to Porto", 260, mono);
    expect(even).toHaveLength(plain.length);
    const widths = even.map(mono);
    expect(Math.max(...widths) - Math.min(...widths)).toBeLessThanOrEqual(Math.max(...plain.map(mono)) - Math.min(...plain.map(mono)));
  });

  it("chooses the largest size that fits the line budget", () => {
    const at = (s: string, size: number): number => s.length * size * 0.5;
    const r = fitText("Portugal, slowly", 400, 1, [120, 80, 60, 40], at);
    expect(r.size).toBe(40);
    expect(r.lines).toEqual(["Portugal, slowly"]);
    const two = fitText("Portugal, slowly", 400, 2, [120, 80, 60, 40], at);
    expect(two.size).toBe(80);
    expect(two.lines).toHaveLength(2);
  });
});

describe("places and tickets", () => {
  it("knows airport codes for bases and falls back to letters", () => {
    expect(placeCode("Lisbon")).toBe("LIS");
    expect(placeCode("Porto")).toBe("OPO");
    expect(placeCode("Kraków, Poland")).toBe("KRK");
    expect(placeCode("Évora")).toBe("EVO");
  });

  it("writes the way in and the way home", () => {
    const bases = [{ name: "Lisbon", nights: 5, lat: null, lng: null }, { name: "Porto", nights: 4, lat: null, lng: null }];
    expect(ticketLine({ origin: "JFK", bases })).toBe("JFK → LIS · OPO → JFK");
    expect(ticketLine({ origin: "jfk", bases: bases.slice(0, 1) })).toBe("JFK → LIS → JFK");
    expect(ticketLine({ origin: null, bases })).toBe("LIS → OPO");
    expect(ticketLine({ origin: "JFK", bases: [] })).toBe("JFK");
  });

  it("formats dates, people and links", () => {
    expect(dateSpan("2027-04-12", "2027-04-21")).toBe("Apr 12 – 21, 2027");
    expect(dateSpan("2027-04-28", "2027-05-07")).toBe("Apr 28 – May 7, 2027");
    expect(dateSpan("2026-12-28", "2027-01-04")).toBe("Dec 28, 2026 – Jan 4, 2027");
    expect(dateSpan(null, null)).toBe("");
    expect(travelersText({ adults: 2, children: 1 })).toBe("2 adults · 1 child");
    expect(travelersText({ adults: 1, children: 0 })).toBe("Solo");
    expect(shareUrl("https://trip.studio/", "ab c")).toBe("https://trip.studio/share/ab%20c");
    expect(displayUrl("https://www.trip.studio/share/x")).toBe("trip.studio/share/x");
  });
});

describe("the trip, laid out", () => {
  it("groups days under the base whose nights they are", () => {
    const groups = dayGroups({
      bases: [{ name: "Lisbon", nights: 5, lat: null, lng: null }, { name: "Porto", nights: 4, lat: null, lng: null }],
      days: Array.from({ length: 10 }, (_, i) => ({ index: i, title: `Day ${i + 1}` })),
    });
    expect(groups.map((g) => [g.base, g.days.length])).toEqual([["Lisbon", 5], ["Porto", 5]]);
  });

  it("reads the summary line into stops, legs and an off-map home", () => {
    const plan = routePlan(PORTUGAL_POST.summary);
    expect(plan.stops.map((s) => s.name)).toEqual(["Lisbon", "Porto"]);
    expect(plan.stops.map((s) => s.n)).toEqual([1, 2]);
    expect(plan.legs).toEqual([{ from: 0, to: 1, mode: "ground" }]);
    expect(plan.away?.code).toBe("JFK");
    expect(plan.km).toBeGreaterThan(11000);
  });

  it("treats a far home point in the line as the away airport, and a near one as a stop", () => {
    const given = routePlan({ ...PORTUGAL_POST.summary, origin: "JFK", home: { lat: 40.7, lng: -74.2 } });
    expect(given.away).toMatchObject({ code: "JFK", at: { lat: 40.7, lng: -74.2 } });
    const far = routePlan({ ...PORTUGAL_POST.summary, origin: null, home: null, path: [JFK, ...PORTUGAL_POST.summary.path, JFK] });
    expect(far.away?.at?.lat).toBeCloseTo(JFK.lat);
    expect(far.stops.every((s) => s.kind !== "home")).toBe(true);
    const near = routePlan({ ...PORTUGAL_POST.summary, origin: "MAD", home: { lat: 40.49, lng: -3.57 }, way: "train" });
    expect(near.away).toBeNull();
    expect(near.stops[0]!.kind).toBe("home");
    expect(near.stops[near.stops.length - 1]!.kind).toBe("home");
    expect(near.legs[0]!.mode).toBe("ground");
  });

  it("builds the card model and describes every card", () => {
    const m = buildShareModel(PORTUGAL_POST, "http://localhost:4100");
    expect(m.ticket).toBe("JFK → LIS · OPO → JFK");
    expect(m.shortUrl).toBe(`localhost:4100/share/${PORTUGAL_POST.shareToken}`);
    expect(m.cost.delta).toEqual({ text: "$245 under plan", under: true });
    expect(m.dayCount).toBe(10);
    for (const kind of ["cover", "route", "days", "cost", "moments"] as const) {
      const alt = cardAlt(kind, m);
      expect(alt.length).toBeGreaterThan(40);
      expect(alt).toContain("Copy this trip");
    }
    expect(cardAlt("route", m)).toContain("Lisbon (5 nights), then Porto (4 nights)");
  });
});

describe("the reel", () => {
  it("prefers H.264 MP4, then VP9, then VP8", () => {
    expect(pickReelType((t) => t === "video/mp4;codecs=avc1" || t.startsWith("video/webm"))).toMatchObject({ ext: "mp4", label: "MP4" });
    expect(pickReelType((t) => t.startsWith("video/webm"))?.type).toBe("video/webm;codecs=vp9");
    expect(pickReelType((t) => t === "video/webm;codecs=vp8")?.type).toBe("video/webm;codecs=vp8");
    expect(pickReelType(() => { throw new Error("no"); })).toBeNull();
  });

  it("schedules the route in order and inside its window", () => {
    const beats = reelBeats({ legPx: [400], stopNights: [5, 4], legTo: [1], arrive: true, depart: true, from: 0.6, to: 6 });
    expect(beats.map((b) => b.kind)).toEqual(["arrive", "stay", "leg", "stay", "depart"]);
    expect(beats[0]!.start).toBeCloseTo(0.6);
    expect(beats[beats.length - 1]!.end).toBeCloseTo(6);
    for (let i = 1; i < beats.length; i++) expect(beats[i]!.start).toBeCloseTo(beats[i - 1]!.end);
  });
});
