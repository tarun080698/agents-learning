import { DestinationPack, TRAITS, Activity } from "@trip/protocol";
import { describe, expect, it } from "vitest";
import { DUEL_BANK, findPack, getPack, listPacks } from "../src/index";

const pack = getPack("vietnam")!;

describe("vietnam pack", () => {
  it("parses with the DestinationPack schema", () => {
    expect(() => DestinationPack.parse(pack)).not.toThrow();
  });

  it("has the required airports, bases and routes", () => {
    const iata = pack.airports.map((a) => a.iata);
    for (const code of ["HAN", "DAD", "SGN", "CXR", "PQC", "HUI"]) expect(iata).toContain(code);
    const baseIds = pack.bases.map((b) => b.id);
    for (const id of ["hanoi", "ha-long-bay", "ninh-binh", "hue", "da-nang", "hoi-an", "ho-chi-minh-city", "can-tho", "phu-quoc", "sapa"]) expect(baseIds).toContain(id);
    expect(pack.routes.length).toBeGreaterThanOrEqual(5);
    for (const r of pack.routes) {
      for (const b of r.baseIds) expect(baseIds).toContain(b);
      expect(iata).toContain(r.entryAirport);
      expect(iata).toContain(r.exitAirport);
      expect(r.minNights).toBeLessThanOrEqual(r.maxNights);
    }
    expect(Math.min(...pack.routes.map((r) => r.minNights))).toBe(3);
    expect(Math.max(...pack.routes.map((r) => r.maxNights))).toBe(14);
  });

  it("covers all 12 months for north, central and south", () => {
    expect(pack.seasons.map((s) => s.month)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    for (const s of pack.seasons) expect(Object.keys(s.byRegion).sort()).toEqual(["central", "north", "south"]);
  });

  it("has 30+ sourced experiences inside Vietnam with unique slug ids", () => {
    expect(pack.experiences.length).toBeGreaterThanOrEqual(30);
    const ids = new Set<string>();
    const baseIds = new Set(pack.bases.map((b) => b.id));
    for (const e of pack.experiences) {
      expect(() => Activity.parse(e)).not.toThrow();
      expect(e.id).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
      expect(ids.has(e.id)).toBe(false);
      ids.add(e.id);
      expect(baseIds.has(e.baseId)).toBe(true);
      expect(e.sources.length).toBeGreaterThanOrEqual(1);
      expect(e.lat).toBeGreaterThan(8);
      expect(e.lat).toBeLessThan(23.5);
      expect(e.lng).toBeGreaterThan(102);
      expect(e.lng).toBeLessThan(110);
      expect(Object.keys(e.traitTags).length).toBeGreaterThan(0);
    }
    for (const b of pack.bases) expect(pack.experiences.some((e) => e.baseId === b.id)).toBe(true);
  });

  it("schedules the Dragon Bridge show on weekend evenings only", () => {
    const show = pack.experiences.find((e) => e.id === "dragon-bridge-fire-show")!;
    expect(show.openDays).toEqual([6, 0]);
    expect(show.bestTime).toBe("evening");
    expect(show.openHours?.open).toBe("21:00");
  });

  it("records that Tet moves and falls on 2027-02-06", () => {
    const tet = pack.events.find((e) => e.name.startsWith("Tết"))!;
    expect(tet.when).toContain("2027-02-06");
    expect(tet.when).toMatch(/moves/);
  });

  it("has transfers between known bases and destination duels", () => {
    const baseIds = new Set(pack.bases.map((b) => b.id));
    for (const t of pack.transfers) {
      expect(baseIds.has(t.from)).toBe(true);
      expect(baseIds.has(t.to)).toBe(true);
      expect(t.minutes).toBeGreaterThan(0);
    }
    expect(pack.transfers.find((t) => t.from === "da-nang" && t.to === "hoi-an")?.minutes).toBe(45);
    expect(pack.duels.length).toBeGreaterThanOrEqual(5);
    expect(pack.sources.length).toBeGreaterThan(5);
  });
});

describe("findPack", () => {
  it("matches country, aliases and base names case-insensitively", () => {
    for (const q of ["Vietnam", "vietnam trip", "Plan a trip for me to VIETNAM, 4 nights and 5 days.", "Hoi An", "hội an", "a week in Da Nang", "Saigon", "Ho Chi Minh City", "Ha Long Bay", "Viet Nam", "Mekong Delta", "Phú Quốc", "sapa"]) {
      expect(findPack(q)?.id, q).toBe("vietnam");
    }
  });
  it("returns null for other destinations and empty input", () => {
    for (const q of ["Japan", "Lisbon for a weekend", "", "   ", "hue"]) {
      if (q === "hue") expect(findPack(q)?.id).toBe("vietnam");
      else expect(findPack(q), q).toBeNull();
    }
  });
  it("lists packs", () => {
    expect(listPacks()).toEqual([{ id: "vietnam", destination: "Vietnam", country: "Vietnam", version: 1 }]);
  });
});

describe("DUEL_BANK", () => {
  it("covers every trait with opposite-signed deltas and null images", () => {
    expect(DUEL_BANK.length).toBeGreaterThanOrEqual(12);
    const covered = new Set(DUEL_BANK.map((d) => d.trait));
    for (const t of TRAITS) expect(covered.has(t), t).toBe(true);
    for (const d of DUEL_BANK) {
      expect(Math.sign(d.a.delta)).toBe(-Math.sign(d.b.delta));
      expect(Math.abs(d.a.delta)).toBeLessThanOrEqual(0.5);
      expect(d.a.image).toBeNull();
      expect(d.b.image).toBeNull();
    }
  });
});
