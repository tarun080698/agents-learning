import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { rememberVia, viaOf, withVia } from "../via";

/** A Map-backed stand-in for the tab's sessionStorage. */
function stubStorage(): Map<string, string> {
  const store = new Map<string, string>();
  (globalThis as { sessionStorage?: unknown }).sessionStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
  };
  return store;
}

describe("where a share link came from", () => {
  beforeEach(() => { stubStorage(); });
  afterEach(() => { delete (globalThis as { sessionStorage?: unknown }).sessionStorage; });

  it("adds ?via= to the share link and keeps what was there", () => {
    expect(withVia("https://tripstudio.app/share/abc", "story")).toBe("https://tripstudio.app/share/abc?via=story");
    expect(withVia("https://tripstudio.app/share/abc?x=1", "reel")).toBe("https://tripstudio.app/share/abc?x=1&via=reel");
    expect(withVia("https://tripstudio.app/share/abc?via=story", "reel")).toBe("https://tripstudio.app/share/abc?via=reel");
  });

  it("leaves a string that is not a URL alone", () => {
    expect(withVia("not a url", "story")).toBe("not a url");
  });

  it("remembers the source per trip for the tab, and ignores anything else", () => {
    rememberVia("abc", "?via=story");
    rememberVia("def", "?via=tiktok");
    expect(viaOf("abc")).toBe("story");
    expect(viaOf("def")).toBeUndefined();
  });

  it("keeps the first source when a later visit has none", () => {
    rememberVia("abc", "?via=reel");
    rememberVia("abc", "");
    expect(viaOf("abc")).toBe("reel");
  });

  it("does nothing, and throws nothing, without storage", () => {
    (globalThis as { sessionStorage?: unknown }).sessionStorage = {
      getItem: () => { throw new Error("blocked"); },
      setItem: () => { throw new Error("blocked"); },
    };
    expect(() => rememberVia("abc", "?via=story")).not.toThrow();
    expect(viaOf("abc")).toBeUndefined();
  });
});
