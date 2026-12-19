import { describe, expect, it } from "vitest";
import { tickPassDue } from "../src/social";

const at = (iso: string) => Date.parse(iso);

describe("tickPassDue", () => {
  it("runs right away when it never ran", () => {
    expect(tickPassDue(null, at("2026-12-18T01:00:00Z"))).toBe(true);
  });

  it("runs once a day, at the first check after 03:00 UTC", () => {
    const ranYesterday = at("2026-12-17T03:10:00Z");
    expect(tickPassDue(ranYesterday, at("2026-12-18T02:59:00Z"))).toBe(false);
    expect(tickPassDue(ranYesterday, at("2026-12-18T03:00:00Z"))).toBe(true);
    expect(tickPassDue(at("2026-12-18T03:05:00Z"), at("2026-12-18T23:00:00Z"))).toBe(false);
  });

  it("catches up after a worker was down over the boundary", () => {
    expect(tickPassDue(at("2026-12-15T04:00:00Z"), at("2026-12-18T01:00:00Z"))).toBe(true);
  });
});
