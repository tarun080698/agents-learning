import { describe, expect, it } from "vitest";
import { hmacHex, safeEqual, signKoolee, stripeSignatureHeader, verifyKooleeSignature, verifyStripeSignature } from "../src/index";

const body = JSON.stringify({ id: "evt_1", type: "account.updated" });
const NOW = 1_800_000_000_000;
const T = Math.floor(NOW / 1000);

describe("Stripe signatures", () => {
  it("accepts a fresh signature from any of the endpoint secrets", () => {
    const header = stripeSignatureHeader(body, "whsec_two", T);
    expect(verifyStripeSignature(body, header, ["whsec_one", "whsec_two"], NOW)).toEqual({ ok: true, timestamp: T });
  });

  it("refuses a missing, malformed, stale or wrong signature, and a changed body", () => {
    const header = stripeSignatureHeader(body, "whsec_one", T);
    expect(verifyStripeSignature(body, null, ["whsec_one"], NOW)).toEqual({ ok: false, reason: "missing" });
    expect(verifyStripeSignature(body, "t=abc,v1=zz", ["whsec_one"], NOW)).toEqual({ ok: false, reason: "malformed" });
    expect(verifyStripeSignature(body, header, ["whsec_one"], NOW + 301_000)).toEqual({ ok: false, reason: "stale" });
    expect(verifyStripeSignature(body, header, ["whsec_other"], NOW)).toEqual({ ok: false, reason: "mismatch" });
    expect(verifyStripeSignature(`${body} `, header, ["whsec_one"], NOW)).toEqual({ ok: false, reason: "mismatch" });
  });
});

describe("Koolee signatures", () => {
  it("accepts sha256=<hex> or bare hex over `${timestamp}.${body}`", () => {
    const s = signKoolee(body, "koolee_secret", T);
    expect(s.signature).toBe(`sha256=${hmacHex("koolee_secret", `${T}.${body}`)}`);
    expect(verifyKooleeSignature(body, s.signature, s.timestamp, ["koolee_secret"], NOW)).toEqual({ ok: true, timestamp: T });
    expect(verifyKooleeSignature(body, s.signature.slice(7), s.timestamp, ["koolee_secret"], NOW).ok).toBe(true);
  });

  it("refuses anything older than five minutes, a moved timestamp, and the wrong secret", () => {
    const s = signKoolee(body, "koolee_secret", T - 301);
    expect(verifyKooleeSignature(body, s.signature, s.timestamp, ["koolee_secret"], NOW)).toEqual({ ok: false, reason: "stale" });
    const fresh = signKoolee(body, "koolee_secret", T);
    // The timestamp is signed too: a replay with a new time does not match.
    expect(verifyKooleeSignature(body, fresh.signature, String(T - 10), ["koolee_secret"], NOW)).toEqual({ ok: false, reason: "mismatch" });
    expect(verifyKooleeSignature(body, fresh.signature, fresh.timestamp, ["nope"], NOW)).toEqual({ ok: false, reason: "mismatch" });
    expect(verifyKooleeSignature(body, null, fresh.timestamp, ["koolee_secret"], NOW)).toEqual({ ok: false, reason: "missing" });
    expect(verifyKooleeSignature(body, "sha256=xyz", fresh.timestamp, ["koolee_secret"], NOW)).toEqual({ ok: false, reason: "malformed" });
  });

  it("compares in constant time and never matches different lengths", () => {
    expect(safeEqual("abc", "abc")).toBe(true);
    expect(safeEqual("abc", "abd")).toBe(false);
    expect(safeEqual("abc", "abcd")).toBe(false);
  });
});
