import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { randomBytes } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { backTo, callbackOrigin, instagramRedirectUri, publicOrigin, readStateCookie, safeNext, setStateCookie, signedRequestField } from "../src/lib/server/instagram";

/* The plumbing of the Instagram sign-in routes: where it may send people back to, and the sealed state cookie. */

const ENV = ["APP_ENCRYPTION_KEY", "INSTAGRAM_REDIRECT_URI"] as const;
const saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));
beforeEach(() => { process.env.APP_ENCRYPTION_KEY = randomBytes(32).toString("hex"); delete process.env.INSTAGRAM_REDIRECT_URI; });
afterEach(() => { for (const k of ENV) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; } });

const req = (url: string, headers: Record<string, string> = {}) => new NextRequest(url, { headers });

describe("safeNext", () => {
  it("keeps same-site paths and turns everything else into the home page", () => {
    expect(safeNext("/trips/abc?tab=photos#top")).toBe("/trips/abc?tab=photos#top");
    for (const bad of [null, "", "https://evil.example/", "//evil.example", "/\\evil.example", "javascript:alert(1)", "evil", "/ spaced", `/${"a".repeat(400)}`]) expect(safeNext(bad)).toBe("/");
  });
});

describe("the sign-in state cookie", () => {
  const state = { state: "s".repeat(32), next: "/trips/abc", uid: "11111111-1111-4111-8111-111111111111" };

  it("is sealed, http-only, scoped to the Instagram routes and short-lived, and reads back untouched", () => {
    const request = req("http://localhost:4100/api/instagram/connect");
    const res = NextResponse.next();
    setStateCookie(res, request, state);
    const cookie = res.cookies.get("ig_oauth")!;
    expect(cookie).toMatchObject({ httpOnly: true, sameSite: "lax", path: "/api/instagram", maxAge: 600, secure: false });
    expect(cookie.value).not.toContain(state.state);
    const back = req("http://localhost:4100/api/instagram/callback", { cookie: `ig_oauth=${cookie.value}` });
    expect(readStateCookie(back)).toEqual(state);
    const https = NextResponse.next();
    setStateCookie(https, req("https://trips.example/api/instagram/connect", { "x-forwarded-proto": "https" }), state);
    expect(https.cookies.get("ig_oauth")!.secure).toBe(true);
  });

  it("is refused when altered, missing, or sealed for something else", () => {
    const res = NextResponse.next();
    setStateCookie(res, req("http://localhost:4100/x"), state);
    const value = res.cookies.get("ig_oauth")!.value;
    const flip = value.slice(0, -2) + (value.endsWith("AA") ? "BB" : "AA");
    for (const cookie of [undefined, "ig_oauth=", `ig_oauth=${flip}`, "ig_oauth=v1.a.b.c", "ig_oauth=garbage"]) {
      expect(readStateCookie(req("http://localhost:4100/api/instagram/callback", cookie ? { cookie } : {}))).toBeNull();
    }
    // A different server key cannot read it.
    process.env.APP_ENCRYPTION_KEY = randomBytes(32).toString("hex");
    expect(readStateCookie(req("http://localhost:4100/api/instagram/callback", { cookie: `ig_oauth=${value}` }))).toBeNull();
  });

  it("sends people back with the outcome in the query and the cookie cleared, never to another site", () => {
    const res = backTo(req("http://localhost:4100/api/instagram/callback"), "//evil.example/x", "connected");
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("http://localhost:4100/?instagram=connected");
    expect(res.cookies.get("ig_oauth")).toMatchObject({ value: "", maxAge: 0 });
    expect(backTo(req("http://localhost:4100/x"), "/trips/abc?tab=photos", "denied").headers.get("location")).toBe("http://localhost:4100/trips/abc?tab=photos&instagram=denied");
  });
});

describe("addresses Meta is told about", () => {
  it("uses the origin the visitor used, or the pinned redirect URI", () => {
    const r = req("http://localhost:4100/api/instagram/connect", { host: "localhost:4100" });
    expect(publicOrigin(r)).toBe("http://localhost:4100");
    expect(instagramRedirectUri(r)).toBe("http://localhost:4100/api/instagram/callback");
    expect(callbackOrigin(r)).toBe("http://localhost:4100");
    const tunnel = req("http://localhost:4100/x", { "x-forwarded-host": "abc.tunnel.example", "x-forwarded-proto": "https" });
    expect(instagramRedirectUri(tunnel)).toBe("https://abc.tunnel.example/api/instagram/callback");
    process.env.INSTAGRAM_REDIRECT_URI = "https://trips.example/api/instagram/callback";
    expect(instagramRedirectUri(r)).toBe("https://trips.example/api/instagram/callback");
    expect(callbackOrigin(r)).toBe("https://trips.example");
    process.env.INSTAGRAM_REDIRECT_URI = "not a url";
    expect(callbackOrigin(r)).toBe("http://localhost:4100");
  });
});

describe("signedRequestField", () => {
  it("reads the form field, and nothing from a body that is empty, oversized or not a form", async () => {
    const post = (body: string) => new Request("http://x.test/", { method: "POST", body });
    expect(await signedRequestField(post("signed_request=a.b"))).toBe("a.b");
    expect(await signedRequestField(post("other=1"))).toBeNull();
    expect(await signedRequestField(post(""))).toBeNull();
    expect(await signedRequestField(post(`signed_request=${"a".repeat(5000)}`))).toBeNull();
    expect(await signedRequestField(post("x".repeat(9000)))).toBeNull();
  });
});
