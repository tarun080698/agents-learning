/**
 * Resolves one Google Places photo per representative place of the Vietnam pack and writes
 * src/packs/vietnam.photos.json (key -> "/api/photo?ref=...&w=800"). The pack merges that file at load.
 *
 *   pnpm --filter @trip/knowledge photos            (live Google Places calls, about 40 requests)
 *
 * Keys: "activity:<experience id>", "duel:<label>", "area:<baseId>:<area name>".
 * Photo resource names can expire; re-run the script when images stop loading. Results are cached in tool_cache
 * for 7 days when DATABASE_URL is set, so a re-run inside that window costs nothing.
 */
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { closeToolCache, getToolUsageTotals, places } from "@trip/tools";
import { getPack } from "../src/index";

const pack = getPack("vietnam");
if (!pack) throw new Error("vietnam pack not found");
if (!process.env.GOOGLE_MAPS_API_KEY) throw new Error("GOOGLE_MAPS_API_KEY is not set");

/** Search text for experiences whose name alone would not find the right place. */
const QUERIES: Record<string, string> = {
  "hoi-an-old-town-walk": "Japanese Covered Bridge Hoi An",
  "hoi-an-lantern-boat": "Hoi An lantern boat Hoai River",
  "my-son-sanctuary": "My Son Sanctuary",
  "tra-que-cooking-class": "Tra Que Vegetable Village Hoi An",
  "cam-thanh-basket-boats": "Bay Mau Coconut Forest Cam Thanh",
  "an-bang-beach": "An Bang Beach Hoi An",
  "hoi-an-central-market": "Hoi An Central Market",
  "hoi-an-countryside-cycle": "Hoi An rice fields Cam Chau",
  "hoi-an-night-market": "Hoi An Night Market Nguyen Hoang",
  "thanh-ha-pottery-village": "Thanh Ha Pottery Village",
  "marble-mountains": "Marble Mountains Da Nang",
  "dragon-bridge-fire-show": "Dragon Bridge Da Nang",
  "han-river-night-cruise": "Han River cruise Da Nang",
  "my-khe-beach": "My Khe Beach Da Nang",
  "han-market": "Han Market Da Nang",
  "son-tra-linh-ung-pagoda": "Linh Ung Pagoda Son Tra",
  "museum-of-cham-sculpture": "Da Nang Museum of Cham Sculpture",
  "ba-na-hills-golden-bridge": "Golden Bridge Ba Na Hills",
  "hai-van-pass": "Hai Van Pass",
  "hue-imperial-city": "Imperial City Hue",
  "tomb-of-khai-dinh": "Tomb of Khai Dinh Hue",
  "perfume-river-boat": "Perfume River Hue",
  "hanoi-old-quarter-walk": "Hanoi Old Quarter",
  "temple-of-literature": "Temple of Literature Hanoi",
  "hanoi-street-food-evening": "Ta Hien Street Hanoi",
  "ha-long-bay-cruise": "Ha Long Bay",
  "lan-ha-bay-kayaking": "Lan Ha Bay Cat Ba",
  "trang-an-boat-tour": "Trang An Scenic Landscape Complex",
  "hang-mua-viewpoint": "Hang Mua viewpoint Ninh Binh",
  "muong-hoa-valley-trek": "Muong Hoa Valley Sapa",
  "fansipan-cable-car": "Fansipan Legend Sapa",
  "war-remnants-museum": "War Remnants Museum Ho Chi Minh City",
  "independence-palace": "Independence Palace Ho Chi Minh City",
  "cai-rang-floating-market": "Cai Rang Floating Market Can Tho",
  "ninh-kieu-wharf-evening": "Ninh Kieu Wharf Can Tho",
  "sao-beach": "Sao Beach Phu Quoc",
  "hon-thom-cable-car": "Hon Thom cable car Phu Quoc",
};

/** Duel labels and stay areas that reuse an experience's photo, and the few that need their own search. */
const ALIASES: Record<string, string> = {
  "duel:Lantern-lit old town": "activity:hoi-an-old-town-walk",
  "duel:Beach bungalow": "activity:an-bang-beach",
  "duel:Street-food crawl": "activity:hanoi-street-food-evening",
  "duel:Sunrise hikes": "activity:hang-mua-viewpoint",
  "duel:Hanoi's Old Quarter on foot": "activity:hanoi-old-quarter-walk",
  "duel:Limestone bays by kayak": "activity:lan-ha-bay-kayaking",
  "duel:Imperial tombs of Hue": "activity:tomb-of-khai-dinh",
  "duel:A hammock on Phu Quoc": "activity:sao-beach",
  "duel:Quiet riverside evenings": "activity:perfume-river-boat",
  "duel:Golden Bridge at Ba Na Hills": "activity:ba-na-hills-golden-bridge",
  "duel:An empty cove on Son Tra": "activity:son-tra-linh-ung-pagoda",
  "duel:The classic Ha Long cruise": "activity:ha-long-bay-cruise",
  "duel:A homestay in a Sapa hill village": "activity:muong-hoa-valley-trek",
  "area:hoi-an:Old Town": "activity:hoi-an-old-town-walk",
  "area:hoi-an:Tra Que": "activity:tra-que-cooking-class",
  "area:hoi-an:An Bang Beach": "activity:an-bang-beach",
  "area:hoi-an:Cam Chau and Cam Thanh": "activity:hoi-an-countryside-cycle",
  "area:da-nang:My Khe Beach": "activity:my-khe-beach",
  "area:da-nang:Han riverfront (Hai Chau)": "activity:dragon-bridge-fire-show",
  "area:da-nang:Son Tra": "activity:son-tra-linh-ung-pagoda",
};
const EXTRA: { key: string; query: string; near: { lat: number; lng: number } }[] = [
  { key: "duel:Chef's tasting menu", query: "fine dining tasting menu restaurant Ho Chi Minh City", near: { lat: 10.7769, lng: 106.7009 } },
  { key: "duel:Slow mornings", query: "Reaching Out Tea House Hoi An", near: { lat: 15.8772, lng: 108.3272 } },
  { key: "duel:Saigon rooftop bars", query: "rooftop bar District 1 Ho Chi Minh City", near: { lat: 10.7757, lng: 106.7004 } },
  { key: "area:hoi-an:An Hoi", query: "An Hoi Bridge Hoi An", near: { lat: 15.8755, lng: 108.3255 } },
  { key: "area:da-nang:An Thuong", query: "An Thuong tourist street Da Nang", near: { lat: 16.05, lng: 108.244 } },
];

async function firstPhoto(query: string, near: { lat: number; lng: number }): Promise<{ url: string; place: string } | null> {
  const results = await places.searchText({ query, near, radiusM: 5_000, maxResults: 4 });
  for (const p of results) {
    const ref = p.photoRefs[0];
    if (ref) return { url: places.photoUrl(ref, 800), place: p.name };
  }
  return null;
}

const jobs: { key: string; query: string; near: { lat: number; lng: number } }[] = [
  ...pack.experiences.filter((e) => QUERIES[e.id]).map((e) => ({ key: `activity:${e.id}`, query: QUERIES[e.id]!, near: { lat: e.lat, lng: e.lng } })),
  ...EXTRA,
];

const out: Record<string, string> = {};
const misses: string[] = [];
console.log(`resolving ${jobs.length} photos`);
for (let i = 0; i < jobs.length; i += 5) {
  await Promise.all(jobs.slice(i, i + 5).map(async (job) => {
    try {
      const hit = await firstPhoto(job.query, job.near);
      if (hit) {
        out[job.key] = hit.url;
        console.log(`  ok   ${job.key}  <-  ${hit.place}`);
      } else {
        misses.push(job.key);
        console.log(`  miss ${job.key}`);
      }
    } catch (error) {
      misses.push(job.key);
      console.log(`  fail ${job.key}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }));
}
for (const [key, target] of Object.entries(ALIASES)) {
  const url = out[target];
  if (url) out[key] = url;
  else misses.push(key);
}

const sorted = Object.fromEntries(Object.entries(out).sort(([a], [b]) => a.localeCompare(b)));
const file = fileURLToPath(new URL("../src/packs/vietnam.photos.json", import.meta.url));
writeFileSync(file, `${JSON.stringify(sorted, null, 2)}\n`);
const usage = getToolUsageTotals();
console.log(`wrote ${Object.keys(sorted).length} entries to ${file}`);
console.log(`misses: ${misses.length ? misses.join(", ") : "none"}`);
console.log(`places requests: ${usage.calls} (cache hits ${usage.cacheHits}), estimated $${usage.usd.toFixed(2)}`);
await closeToolCache();
